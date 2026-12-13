import { recordNonFatalError, recordNonFatalErrorEffect } from "@openagentsinc/shared/error-format.ts"
import { Model, Plugin } from "@opencode/plugin/effect"
import { Duration, Effect, Option } from "effect"
import {
  SEARCH_CONVERSATIONS_TOOL_NAME
} from "../conversationSearch.ts"
import {
  CALL_DYNAMIC_TOOL_NAME,
  DELEGATE_AGENT_TOOL_NAME,
  GET_DYNAMIC_TOOLS_NAME,
  PROGRAMMATIC_BATCH_TOOL_NAME,
  stripOpenCodeCodeModeSection,
  TIER1_STATIC_CORE_TOOLS
} from "../dynamicTools.ts"
import {
  buildCompactBenchSummary,
  ACK_NOTIFICATION_TOOL_NAME,
  advanceLongReasoningReminder,
  buildCoordinatorSystemPrompt,
  buildExploreSubagentSystemPrompt,
  buildPastChatSubagentSystemPrompt,
  buildVerifySubagentSystemPrompt,
  COMPACTION_32K_POST_TARGET_TOKENS,
  type ContextDeltaSnapshot,
  detectLatestTruncatedWriteToolFailure,
  detectReasoningRepeatSeverity,
  isSpecialistAgentRole,
  buildCompactLocalCodingSystemPrompt,
  buildContextDeltaReminder,
  buildForkedSubagentContext,
  buildHillclimbedCodingSystemPrompt,
  buildQueryKnowledgeRecall,
  captureCacheStableGitSnapshot,
  computePromptPrefixFingerprint,
  computePromptTokenBreakdown,
  createEmptyFaithCheckReceipts,
  diffPromptPrefixFingerprints,
  discoverMultiRepoWorkspaceSection,
  estimateTextTokens,
  extractSessionDateFromTexts,
  extractUserSecurityConstraints,
  formatInitialSessionContextBlock,
  formatLongReasoningReminderBlock,
  formatStreamTruncationRecoveryReminder,
  isForkChildSession,
  isGoalModePrompt,
  isPatchEditingModel,
  isTruncatedStreamError,
  prependInitialSessionContextToFirstMessage,
  resolveAgentCapabilityProfile,
  resolveHarnessModelIdentity,
  resolveSessionTieredModelRoute,
  sanitizeUserGoalText,
  stabilizePsionicSessionDate
} from "../oaHarnessCore.ts"
import { AGENT_Q_PROVIDER_ID } from "../agentQProviderPlugin.ts"
import { OPENAGENTS_PROVIDER_ID } from "../neonProviderPlugin.ts"
import { PSIONIC_PROVIDER_ID } from "../psionicProviderPlugin.ts"
import { executeOlmicroStepZeroJudgment } from "../q/classE/olmicroCurator.ts"
import {
  DEFAULT_Q_POST_PRUNE_RELIEF_RATIO,
  createLiveSymbolicSessionRuntime,
  findBalancedEpochCutoverIndex,
  formatEpochCompiledCheckpointText,
  formatQBudgetModeDeltaBlock,
  prependStepZeroBriefingToFirstMessage,
  pruneOpenCodeMessagesToolResults,
  Q_LEDGER_TOOL_NAME,
  resolveQBudgetModeFromPrompt,
  syncSymbolicLedgerFromSession
} from "../q/liveSymbolicHarness.ts"
import {
  projectMcpCatalogToDisk,
  resolveOpenAgentsSessionsRoot,
  resolveSessionTerminalsDir,
} from "../sessionArtifacts.ts"
import { computeCompactionPrefixDigest } from "../speculativeCompaction.ts"
import {
  evaluateCalibratedMultiTierRoute,
  validateWorkingSetCompactorDraftWithMemTrace
} from "../sidecars/olmicroLayer2Sidecars.ts"
import { captureCacheStableWorkspaceLandmarks, WORKSPACE_MAP_TOOL_NAME } from "../workspaceIndex.ts"
import {
  appendDeltaToContextMessage,
  applyStickyBreakEvenObsMask,
  buildContextCheckpointMessage,
  convertSessionMessagesToCompactable,
  estimateMessageChars,
  extractMessagePrimaryText,
  findLastContextTailMessageIndex
} from "./contextAndSpillHelpers.ts"
import {
  asRecord,
  type HarnessPluginRuntime,
  resolveActiveTimezone,
} from "./pluginTypes.ts"
import { GITHUB_TOOL_NAMES, isGitHubToolName } from "../tools/githubTools.ts"

export const selectLocalQwenStaticToolNames = (
  allToolNames: ReadonlyArray<string>,
  opts: {
    readonly hasShellInTools: boolean
    readonly usePatchTool: boolean
    readonly roleLower: string
    readonly isAgentQ: boolean
    readonly contextTokens: number
    readonly dynamicToolsEnabled: boolean
    readonly includeDelegateAgentTool: boolean
    readonly includeGitHubTools?: boolean | undefined
    readonly isExternalTargetId?: ((name: string) => boolean) | undefined
  }
): ReadonlyArray<string> => {
  const out: Array<string> = []
  for (const name of [...allToolNames].sort()) {
    if (name.startsWith("__oa_container_")) continue
    if (name.startsWith("lsp_")) continue
    if (opts.isExternalTargetId?.(name) === true) continue
    if (isGitHubToolName(name)) {
      if (opts.includeGitHubTools === true) {
        out.push(name)
      }
      continue
    }
    if (name === "bash" && opts.hasShellInTools) continue
    if (opts.usePatchTool && (name === "edit" || name === "write")) continue
    if (!opts.usePatchTool && name === "patch") continue
    if (opts.roleLower === "worker" && (name === "question" || name === "subagent")) continue
    if (!opts.isAgentQ && name === Q_LEDGER_TOOL_NAME) continue
    if (name === DELEGATE_AGENT_TOOL_NAME) {
      if (opts.includeDelegateAgentTool) {
        out.push(name)
      }
      continue
    }
    if (
      opts.isAgentQ &&
      opts.contextTokens >= 65_536 &&
      opts.dynamicToolsEnabled &&
      (name === GET_DYNAMIC_TOOLS_NAME || name === CALL_DYNAMIC_TOOL_NAME)
    ) {
      out.push(name)
      continue
    }
    if (
      name === ACK_NOTIFICATION_TOOL_NAME ||
      name === GET_DYNAMIC_TOOLS_NAME ||
      name === CALL_DYNAMIC_TOOL_NAME ||
      name === SEARCH_CONVERSATIONS_TOOL_NAME ||
      name === WORKSPACE_MAP_TOOL_NAME ||
      name === PROGRAMMATIC_BATCH_TOOL_NAME ||
      name === "generate_image" ||
      name === "generate_video" ||
      name === "execute" ||
      name === "subagent" ||
      name === "skill"
    ) {
      continue
    }
    if (opts.contextTokens <= 16_384 && name.startsWith("memory_")) continue
    if (
      opts.contextTokens <= 8_192 &&
      (name === "question" || name === "webfetch" || name === "websearch")
    ) {
      continue
    }
    out.push(name)
  }
  return out
}

export const buildStaticLocalQwenSystemPrompt = (opts: {
  readonly cwd: string
  readonly providerID: string
  readonly modelID?: string | undefined
  readonly contextTokens: number
  readonly multiRepoDiscovery?: boolean | undefined
  readonly workspaceIndex?: boolean | undefined
  readonly indexDir?: string | undefined
  readonly precomputedLandmarkSection?: string | null | undefined
  readonly precomputedMultiRepoSection?: string | null | undefined
}): string => {
  const includeWorkspaceDumps = opts.contextTokens > 16_384
  const landmarkSection = includeWorkspaceDumps
    ? (opts.precomputedLandmarkSection ??
      (opts.workspaceIndex !== false
        ? captureCacheStableWorkspaceLandmarks(
            opts.cwd,
            opts.indexDir ? { indexRootDir: opts.indexDir } : undefined
          )
        : ""))
    : ""
  const multiRepoSection = includeWorkspaceDumps
    ? (opts.precomputedMultiRepoSection ??
      (opts.multiRepoDiscovery !== false ? discoverMultiRepoWorkspaceSection(opts.cwd) : ""))
    : ""
  return buildCompactLocalCodingSystemPrompt({
    cwd: opts.cwd,
    modelIdentity: resolveHarnessModelIdentity(opts.providerID, opts.modelID),
    contextTokens: opts.contextTokens,
    landmarkSection,
    multiRepoSection
  })
}

export const registerHarnessPromptAndContextHooks = (
  rt: HarnessPluginRuntime,
  ctx: Plugin.Context
) =>
  Effect.gen(function* () {
  const {
    options,
    cfg,
    diag,
    ledger,
    allowedProviders,
    projectsRootForAgents,
    dynamicRegistry,
    speculativeOrchestrator,
    forkChildSessions,
    explicitModelSubagentSessions,
    pendingSubagentSpawns,
    pendingSpawnByCallId,
    boundChildSubagents,
    isProviderAllowed,
    resolveSessionProviderAndContext,
    ensureInitialDirtyPaths,
    getSessionState,
    ensureMountedStoresInitialized,
    tryBindPendingChildByMeta,
    resetTurnStepState,
    setRepeatBumpLevel
  } = rt

        yield* ctx.session.hook("prompt", (event) =>
          Effect.sync(() => {
            const st = getSessionState(event.sessionID)
            ensureInitialDirtyPaths(st)
            st.isAutonomousWakeupTurn = false
            st.latestWakeupText = ""
            st.turnAcknowledgedQuietly = false
            st.faithRetries = 0
            st.sidecarSemanticFaithRetries = 0
            st.pmBacktracks = 0
            st.receipts = createEmptyFaithCheckReceipts()
            st.pendingShellSnapshots.clear()
            st.checkStoredTruncationNextContext = true
            resetTurnStepState(st)
            setRepeatBumpLevel(event.sessionID, st, 0)

            const rawText = typeof event.prompt.text === "string" ? event.prompt.text : ""
            if (/^\/goal\s+(?:clear|stop|off|reset|none|cancel)\b/i.test(rawText.trim())) {
              st.isGoalModeTurn = false
              st.goalModeStatus = "inactive"
            } else if (/^\/goal(?:\s|$)/i.test(rawText.trim())) {
              st.isGoalModeTurn = true
              st.goalModeStatus = "active"
              st.goalVerifyGateRetries = 0
              st.cleanVerifyReceipts.length = 0
            } else {
              st.isGoalModeTurn = isGoalModePrompt(rawText) || st.goalModeStatus === "active"
            }
            const cleanGoal = sanitizeUserGoalText(rawText)
            if (cleanGoal) {
              if (!st.originalUserGoal) {
                st.originalUserGoal = cleanGoal
              }
              st.latestUserTurnText = cleanGoal
            }
              if (rawText.trim()) {
                const extractedConstraints = extractUserSecurityConstraints(
                  [{ role: "user", text: rawText }],
                  st.userSecurityConstraints
                )
                st.userSecurityConstraints.splice(0, st.userSecurityConstraints.length, ...extractedConstraints)
              }
              if (st.qSymbolic !== null && rawText.trim()) {
                st.qSymbolic.budgetMode = resolveQBudgetModeFromPrompt(rawText, st.qSymbolic.budgetMode)
              }

            // Layer-2 Role A (`router_rescue`) Turn-0 calibrated multi-tier route shadow evaluation (#14272):
            // Strictly read-only / shadow unless Quarantine-promoted; zero prompt or prefix mutations.
            if (rt.sidecarCoordinator.getMode() !== "off" && cleanGoal.length > 0) {
              const activeForRoute = resolveSessionProviderAndContext(event.sessionID, st)
              const routeMode = rt.sidecarCoordinator.getRoleEffectiveMode("router_rescue")
              const explicitFileMatches =
                cleanGoal.match(/\b[A-Za-z0-9_.-]+\.(?:ts|tsx|coax|swift|rs|py|css|html)\b/g) ?? []
              const requiresDeepRefactor =
                /\b(?:refactor|migrate|multi-repo|architecture|across all|end-to-end)\b/i.test(cleanGoal) ||
                explicitFileMatches.length >= 4
              const isAuxShortTask =
                !requiresDeepRefactor &&
                cleanGoal.length <= 220 &&
                /\b(?:title|classify|summarize|triage|grep)\b/i.test(cleanGoal)
              const routeDecision = evaluateCalibratedMultiTierRoute({
                promptTokens: Math.max(1, estimateTextTokens(rawText.length)),
                estimatedFilesToTouch: explicitFileMatches.length,
                isAuxiliarySystemOneTask: isAuxShortTask,
                requiresMultiRepoOrDeepRefactor: requiresDeepRefactor,
                offlineLocalOnlyMode: activeForRoute.providerID === PSIONIC_PROVIDER_ID,
                localOlmicroHealthy: false,
                localInklingHealthy: activeForRoute.providerID === PSIONIC_PROVIDER_ID
              })
              diag.sidecarShadowEvaluations += 1
              rt.sidecarCoordinator.recordObservation({
                sessionId: String(event.sessionID),
                role: "router_rescue",
                mode: routeMode,
                stepOrTurn: st.contextTurnCount,
                summary: `turn_route=${routeDecision.chosenTier} (${routeDecision.reason})`,
                prediction: {
                  trigger: "turn_prompt",
                  chosenTier: routeDecision.chosenTier,
                  reason: routeDecision.reason,
                  scores: routeDecision.scores,
                  activeProviderID: activeForRoute.providerID
                }
              })
            }

            if (!cfg.knowledgeRecall) return
            if (!rawText.trim()) return
            const active = resolveSessionProviderAndContext(event.sessionID, st)
            const recallMaxBytes =
              active.providerID === PSIONIC_PROVIDER_ID
                ? active.contextTokens <= 8_192
                  ? 1200
                  : active.contextTokens <= 16_384
                    ? 1800
                    : 2400
                : 2400
            const recall = buildQueryKnowledgeRecall(st.cwd, rawText, process.env, recallMaxBytes)
            if (recall) {
              diag.knowledgeRecalls += 1
              event.prompt.text = `${rawText}\n\n${recall}`
            }
          })
        )

        const providerHookFilter =
          allowedProviders !== null && allowedProviders.size === 1
            ? { providerID: [...allowedProviders][0]! }
            : undefined

        // 4a. Observe mid-stream truncation retries (`stream_interrupted` / `ended without finish_reason`)
        // so the subsequent retry `context` hook inspects `ctx.session.context` even when OpenCode's
        // `toLLMMessages` drops unexecuted failed assistant tool parts (#14374).
        yield* ctx.session.hook(
          "retry",
          (retryEv) =>
            Effect.sync(() => {
              if (isTruncatedStreamError(retryEv.error)) {
                getSessionState(retryEv.sessionID).checkStoredTruncationNextContext = true
              }
            }),
          providerHookFilter
        )

        // 4b. Tiered model resolution: route auxiliary `title` requests and default read-only
        // `explore` / `past_chat` subagents to the provider's fast tier before context assembly (#14263).
        yield* ctx.session.hook(
          "experimental.model.resolve",
          (event) =>
            Effect.gen(function* () {
              const providerId = String(event.model.providerID)
              if (!isProviderAllowed(providerId)) return
              const sid = String(event.sessionID)
              const agentLower = String(event.agent).trim().toLowerCase()
              if (!boundChildSubagents.has(sid) && pendingSubagentSpawns.length > 0) {
                const sInfo = yield* ctx.session
                  .get({ sessionID: event.sessionID })
                  .pipe(Effect.orElseSucceed(() => undefined))
                const sData = sInfo ? asRecord((sInfo as unknown as Record<string, unknown>)["data"] ?? sInfo) : null
                if (sData) {
                  const parentId = typeof sData["parentID"] === "string" ? sData["parentID"] : ""
                  const sTitle = typeof sData["title"] === "string" ? sData["title"].trim() : ""
                  if (parentId) {
                    tryBindPendingChildByMeta(sid, parentId, agentLower, sTitle)
                  }
                }
              }
              const hasExplicitOverride = explicitModelSubagentSessions.has(sid)

              const decision = resolveSessionTieredModelRoute({
                enabled: cfg.tieredModelRouting,
                providerID: providerId,
                currentModelId: String(event.model.id),
                agent: agentLower,
                kind: event.kind,
                hasExplicitSubagentModelOverride: hasExplicitOverride,
                fastModelOverride: cfg.fastModelId
              })
              if (decision.nextModelId !== null) {
                event.model = Model.Ref.make({
                  providerID: event.model.providerID,
                  id: Model.ID.make(decision.nextModelId)
                })
                diag.tieredModelRoutes += 1
                if (decision.reason === "title") {
                  diag.tieredTitleRoutes += 1
                } else if (decision.reason === "subagent_fast") {
                  diag.tieredSubagentFastRoutes += 1
                }
              }
            }),
          providerHookFilter
        )

        // 5. Context hook: byte-stable hillclimbed/local system prompt + PINNED + Verified Memory + ObsMask
        yield* ctx.session.hook(
          "context",
          (event) =>
            Effect.gen(function* () {
              if (cfg.dynamicTools) {
                const liveTools = yield* ctx.tool.list()
                dynamicRegistry.syncOpenCodeTools(liveTools, {
                  suppressOpenCodeSessionSearch: cfg.conversationSearch,
                  allowProgrammaticBatchTool: cfg.programmaticBatchTool
                })
              }
              const preSt = getSessionState(event.sessionID)
              const preActive = resolveSessionProviderAndContext(
                event.sessionID,
                preSt,
                String(event.model.providerID)
              )
              const preRoleLower = String(event.agent ?? "build").trim().toLowerCase()
              const preIsScout =
                preRoleLower === "explore" ||
                preRoleLower === "past_chat" ||
                preRoleLower === "title" ||
                preRoleLower === "compaction" ||
                preRoleLower === "summary"

              // Agent Q Phase Q6.2 (#14377): Run `< 250 ms` Step-0 deterministic probe battery +
              // hardware-aware `Olmicro` `Judgment` curation ONCE before Token 1 on new sessions.
              if (
                cfg.qStepZeroProbes &&
                preActive.providerID === AGENT_Q_PROVIDER_ID &&
                isProviderAllowed(preActive.providerID) &&
                !preIsScout
              ) {
                const sessionsRootPre = resolveOpenAgentsSessionsRoot(options.sessionsDir)
                if (preSt.qSymbolic === null) {
                  preSt.qSymbolic = createLiveSymbolicSessionRuntime({
                    sessionsRoot: sessionsRootPre,
                    sessionID: String(event.sessionID),
                    cwd: preSt.cwd,
                    initialPromptText: preSt.originalUserGoal || preSt.latestUserTurnText,
                    userSecurityConstraints: preSt.userSecurityConstraints
                  })
                }
                if (preSt.qSymbolic.stepZeroBriefing === null) {
                  const firstPromptText =
                    preSt.originalUserGoal ||
                    preSt.latestUserTurnText ||
                    (event.messages.length > 0 ? extractMessagePrimaryText(event.messages[0]) : "")
                  if (firstPromptText.trim().length > 0) {
                    const judgmentReceiptOpt = yield* Effect.tryPromise({
                      try: () =>
                        executeOlmicroStepZeroJudgment({
                          rootCwd: preSt.cwd,
                          prompt: firstPromptText
                        }),
                      catch: (err) => (err instanceof Error ? err.message : String(err))
                    }).pipe(
                      Effect.timeoutOption(Duration.millis(500)),
                      Effect.catch((err) =>
                        recordNonFatalErrorEffect("promptAndContextHooks", err, "step-zero-judgment").pipe(
                          Effect.as(Option.none())
                        )
                      )
                    )
                    const judgmentReceipt = Option.getOrNull(judgmentReceiptOpt)
                    if (judgmentReceipt) {
                      preSt.qSymbolic.stepZeroBriefing =
                        judgmentReceipt.briefing.renderedEpochZeroBriefing
                      preSt.qSymbolic.stepZeroElapsedMs = judgmentReceipt.briefing.elapsedMs
                      preSt.qSymbolic.stepZeroUsedOlmicroSidecar =
                        judgmentReceipt.usedOlmicroCheckpointVocab ||
                        judgmentReceipt.usedLiveSidecarEndpoint
                      for (const fullAbs of judgmentReceipt.briefing.resolvedFullTargetPaths) {
                        preSt.viewedAbsPaths.add(fullAbs)
                        rt.recordTrackedFile(preSt, fullAbs, false)
                      }
                      if (judgmentReceipt.briefing.renderedEpochZeroBriefing.length > 0) {
                        diag.qStepZeroBriefings += 1
                      }
                    } else {
                      preSt.qSymbolic.stepZeroBriefing = ""
                    }
                  }
                }
              }

              const storedSessionItems: ReadonlyArray<unknown> =
                preSt.checkStoredTruncationNextContext && typeof ctx.session?.context === "function"
                  ? yield* ctx.session
                      .context({ sessionID: event.sessionID })
                      .pipe(Effect.catch(() => Effect.succeed([] as ReadonlyArray<unknown>)))
                  : []
              let overshootWarning: string | null = null
              yield* Effect.sync(() => {
              const st = getSessionState(event.sessionID)
              const active = resolveSessionProviderAndContext(
                event.sessionID,
                st,
                String(event.model.providerID)
              )
              if (!isProviderAllowed(active.providerID)) return
              ensureInitialDirtyPaths(st)
              st.contextTurnCount += 1
              st.lastProviderID = active.providerID
              st.lastContextTokens = active.contextTokens

              // Track whether the current turn was opened by an autonomous `<background-result>` wakeup (#14251).
              {
                let latestNonToolText = ""
                for (let i = event.messages.length - 1; i >= 0; i--) {
                  const m = event.messages[i] as unknown as Record<string, unknown>
                  if (m["role"] === "user") {
                    const c = m["content"]
                    if (typeof c === "string") {
                      latestNonToolText = c
                    } else if (Array.isArray(c)) {
                      latestNonToolText = c
                        .map((part) => {
                          const p = asRecord(part)
                          return typeof p["text"] === "string" ? p["text"] : ""
                        })
                        .join("\n")
                    }
                    break
                  }
                }
                if (options.isAutonomousTurn?.(event.sessionID)) {
                  st.isAutonomousWakeupTurn = true
                  if (latestNonToolText.includes("<background-result")) {
                    st.latestWakeupText = latestNonToolText
                  }
                } else if (latestNonToolText.includes("<background-result")) {
                  st.isAutonomousWakeupTurn = true
                  st.latestWakeupText = latestNonToolText
                } else {
                  st.isAutonomousWakeupTurn = false
                  st.latestWakeupText = ""
                }
              }

              const modelRefId = String(
                (event.model as unknown as Record<string, unknown>)["id"] ??
                  (event.model as unknown as Record<string, unknown>)["modelID"] ??
                  ""
              )

              const sidStr = String(event.sessionID)
              const roleLower = String(event.agent ?? "build").trim().toLowerCase()
              if (isForkChildSession(event.messages)) {
                st.isForkChild = true
                forkChildSessions.add(sidStr)
              }
              const boundChild = boundChildSubagents.get(sidStr)
              const isScoutRole =
                roleLower === "explore" ||
                roleLower === "past_chat" ||
                roleLower === "title" ||
                roleLower === "compaction" ||
                roleLower === "summary"
              const isSpecialist = isSpecialistAgentRole(roleLower)

              const isPsionic = active.providerID === PSIONIC_PROVIDER_ID
              const isAgentQ = active.providerID === AGENT_Q_PROVIDER_ID
              const isLocalQwen = isPsionic || isAgentQ
              const sessionsRootForQ = resolveOpenAgentsSessionsRoot(options.sessionsDir)
              if (isAgentQ && !isScoutRole) {
                if (st.qSymbolic === null) {
                  st.qSymbolic = createLiveSymbolicSessionRuntime({
                    sessionsRoot: sessionsRootForQ,
                    sessionID: sidStr,
                    cwd: st.cwd,
                    initialPromptText: st.originalUserGoal || st.latestUserTurnText,
                    userSecurityConstraints: st.userSecurityConstraints
                  })
                } else {
                  st.qSymbolic.budgetMode = resolveQBudgetModeFromPrompt(
                    st.latestUserTurnText || st.originalUserGoal,
                    st.qSymbolic.budgetMode
                  )
                }
                syncSymbolicLedgerFromSession({
                  runtime: st.qSymbolic,
                  cwd: st.cwd,
                  sessionsRoot: sessionsRootForQ,
                  sessionID: sidStr,
                  originalUserGoal: st.originalUserGoal,
                  latestUserTurnText: st.latestUserTurnText,
                  userSecurityConstraints: st.userSecurityConstraints,
                  trackedFiles: [...st.trackedFiles.values()],
                  trackedCmds: st.trackedCmds,
                  seq: st.seq
                })
              }
              const includeWorkspaceDumps = !isScoutRole && (!isLocalQwen || active.contextTokens > 16_384)

              // Cache session-start multi-repo & git snapshots ONCE per session so the static prefix stays byte-stable
              // (omitted on `explore` / `past_chat` scouts to keep scout prompts strictly < 800 tokens, #14266).
              if (includeWorkspaceDumps && cfg.multiRepoDiscovery && st.staticMultiRepoSection === null) {
                st.staticMultiRepoSection = discoverMultiRepoWorkspaceSection(st.cwd)
              }
              if (!isLocalQwen && includeWorkspaceDumps && cfg.gitSnapshot && st.staticGitSnapshotSection === null) {
                st.staticGitSnapshotSection = captureCacheStableGitSnapshot(st.cwd)
              }
              if (includeWorkspaceDumps && cfg.workspaceIndex && st.staticLandmarkSection === null) {
                st.staticLandmarkSection = captureCacheStableWorkspaceLandmarks(
                  st.cwd,
                  options.indexDir ? { indexRootDir: options.indexDir } : undefined
                )
              }

              const activeMemorySection =
                !isScoutRole && cfg.memoryTools
                  ? ledger.buildActiveMemorySection({
                      projectRoot: st.cwd,
                      sessionId: event.sessionID
                    })
                  : ""
              const currentPinnedContext = isScoutRole ? "" : (options.getPinnedContext?.() ?? "")
              const currentTimezone = resolveActiveTimezone(options.getTimezone)
              const isCompactMicroLocal = isPsionic && active.contextTokens <= 32_768
              const activeExternalDelegates = (
                options.getEnabledExternalDelegates?.(sidStr) ?? []
              )
                .slice()
                .sort()
              const currentDelegatesKey = activeExternalDelegates.join(",")
              const activeGitHubAuth = !isScoutRole ? (options.getGitHubAuth?.(sidStr) ?? null) : null
              const includeGitHubTools = Boolean(
                activeGitHubAuth && activeGitHubAuth.token.trim().length > 0
              )
              const currentGitHubKey = includeGitHubTools
                ? `enabled:${activeGitHubAuth?.login?.trim() || "token"}`
                : "disabled"
              const currentDynamicCatalog =
                !isScoutRole && !isCompactMicroLocal && cfg.dynamicTools
                  ? dynamicRegistry.buildCatalogSection({
                      omitOnDemandBatchFromSystem: true,
                      omitDelegateAgentFromSystem: true
                    })
                  : ""
              if (!isCompactMicroLocal && cfg.dynamicTools && st.lastProjectedMcpDigest !== currentDynamicCatalog) {
                st.lastProjectedMcpDigest = currentDynamicCatalog
                const projectedNs = dynamicRegistry.exportProjectedNamespaces()
                if (projectedNs.length > 0) {
                  try {
                    projectMcpCatalogToDisk({
                      sessionId: event.sessionID,
                      namespaces: projectedNs,
                      sessionsRoot: resolveOpenAgentsSessionsRoot(options.sessionsDir)
                    })
                  } catch (err) {
                    recordNonFatalError("promptAndContextHooks", err, "project-mcp-catalog")
                  }
                }
              }

              const modelIdentity = resolveHarnessModelIdentity(active.providerID, modelRefId)
              const capabilityProfile = resolveAgentCapabilityProfile({
                providerID: active.providerID,
                modelID: modelRefId,
                contextTokens: active.contextTokens,
                agentRole: String(event.agent ?? "build"),
                dynamicToolsEnabled: cfg.dynamicTools,
                diskToolSpill: cfg.diskToolSpill
              })
              const usePatchTool = capabilityProfile.profileId === "cloud_patch_family" || isPatchEditingModel(modelRefId)

              // Freeze OpenCode's `Today's date:` system line once per session across ALL
              // providers (local Psionic AND cloud Vertex/Anthropic/OpenAI) so midnight
              // date rollovers never bust token-0 prefix caches (#14224, #14230).
              if (!st.frozenSessionDate) {
                const sysTexts = event.system.map((p) => (typeof p.text === "string" ? p.text : ""))
                st.frozenSessionDate = extractSessionDateFromTexts(sysTexts) ?? new Date().toDateString()
              }
              stabilizePsionicSessionDate(event.system, event.messages, st.frozenSessionDate)

              const contextTier = isLocalQwen
                ? active.contextTokens <= 8_192
                  ? "psionic:8k"
                  : active.contextTokens <= 16_384
                    ? "psionic:16k"
                    : "psionic:32k+"
                : "cloud"
              const providerOrTierSwitched =
                st.frozenPrefixBaseline !== null &&
                (st.frozenPrefixBaseline.providerId !== active.providerID ||
                  st.frozenPrefixBaseline.contextTier !== contextTier)
              if (!cfg.prefixFreeze || st.frozenPrefixBaseline === null || providerOrTierSwitched) {
                const sessionTerminalsDir = resolveSessionTerminalsDir(
                  event.sessionID,
                  resolveOpenAgentsSessionsRoot(options.sessionsDir)
                )
                const mountedStores = cfg.persistentStores
                  ? ensureMountedStoresInitialized(event.sessionID)
                  : null
                const baseSysPrompt = isLocalQwen
                  ? buildCompactLocalCodingSystemPrompt({
                      cwd: st.cwd,
                      modelIdentity,
                      contextTokens: active.contextTokens,
                      landmarkSection: includeWorkspaceDumps ? (st.staticLandmarkSection ?? "") : "",
                      multiRepoSection: includeWorkspaceDumps ? (st.staticMultiRepoSection ?? "") : ""
                    })
                  : buildHillclimbedCodingSystemPrompt({
                      cwd: st.cwd,
                      modelIdentity,
                      memoryToolsEnabled: cfg.memoryTools,
                      ackNotificationEnabled: cfg.ackNotification,
                      toolEfficiencyPrompt: cfg.toolEfficiencyPrompt,
                      situationalRoutingPrompt: cfg.situationalRoutingPrompt,
                      includeNoRevertsPrompt:
                        cfg.situationalRoutingPrompt && capabilityProfile.includeNoRevertsPrompt,
                      lspToolsEnabled: cfg.lspTools && cfg.dynamicTools,
                      usePatchTool,
                      dynamicCatalogSection: currentDynamicCatalog,
                      cloudSandbox: process.env["OA_CLOUD_SANDBOX"] === "1",
                      multiRepoSection: st.staticMultiRepoSection ?? "",
                      landmarkSection: st.staticLandmarkSection ?? "",
                      pinnedContext: currentPinnedContext,
                      activeMemorySection,
                      ...(mountedStores
                        ? {
                            personalStoreDir: mountedStores.personalStoreFilesDir
                          }
                        : {})
                    })
                const frozenInitialSessionContextBlock = isScoutRole
                  ? ""
                  : isLocalQwen
                    ? formatInitialSessionContextBlock({
                        pinnedContext: currentPinnedContext,
                        activeMemorySection
                      })
                    : formatInitialSessionContextBlock({
                        gitSnapshotSection: st.staticGitSnapshotSection ?? "",
                        terminalsDir: sessionTerminalsDir,
                        ...(mountedStores
                          ? { sessionStoreDir: mountedStores.sessionStoreFilesDir }
                          : {})
                      })
                const frozenSysPrompt =
                  !cfg.prefixFreeze && currentTimezone
                    ? `${baseSysPrompt}\n\nTimezone: ${currentTimezone}`
                    : baseSysPrompt
                st.frozenPrefixBaseline = {
                  providerId: active.providerID,
                  contextTier,
                  customSysPrompt: frozenSysPrompt,
                  includeDelegateAgentTool: activeExternalDelegates.length > 0,
                  includeGitHubTools,
                  frozenInitialSessionContextBlock
                }
                st.lastEmittedContextState = {
                  activeMemory: activeMemorySection,
                  pinnedContext: currentPinnedContext,
                  timezone: currentTimezone,
                  dynamicCatalog: currentDynamicCatalog
                }
                st.lastEmittedDelegatesKey = currentDelegatesKey
                st.lastEmittedGitHubKey = currentGitHubKey
                st.stickyContextDeltas.length = 0
                if (providerOrTierSwitched) {
                  st.lastPrefixFingerprint = null
                }
              } else if (
                st.frozenPrefixBaseline !== null &&
                Boolean(st.frozenPrefixBaseline.includeGitHubTools) !== includeGitHubTools
              ) {
                st.frozenPrefixBaseline = {
                  ...st.frozenPrefixBaseline,
                  includeGitHubTools,
                  frozenToolNames: undefined
                }
                st.lastPrefixFingerprint = null
              }

              // Apply KV-cache-preserving Same-Model Fork or Cross-Model `<parent_conversation>` relay (#14266)
              let appliedSameModelCacheExactFork = false
              if (boundChild?.forkRequested && boundChild.parentForkSnapshot) {
                if (!boundChild.cachedForkContext) {
                  boundChild.cachedForkContext = buildForkedSubagentContext({
                    parentSnapshot: boundChild.parentForkSnapshot,
                    childProviderID: active.providerID,
                    childModelID: modelRefId,
                    childDirectivePrompt:
                      pendingSpawnByCallId.size >= 0
                        ? extractMessagePrimaryText(event.messages[0])
                            .replace(/^You are a subagent spawned by another session\.\s*/i, "")
                            .trim()
                        : "",
                    forkTurns: boundChild.forkTurns
                  })
                }
                const firstRawText =
                  event.messages.length > 0 ? extractMessagePrimaryText(event.messages[0]) : ""
                if (!firstRawText.startsWith("<conversation-checkpoint>")) {
                  event.messages.splice(
                    0,
                    1,
                    ...(boundChild.cachedForkContext.messages.map((m) => structuredClone(m)) as typeof event.messages)
                  )
                }
                if (
                  boundChild.cachedForkContext.mode === "same_model_cache_exact" &&
                  boundChild.cachedForkContext.system &&
                  boundChild.cachedForkContext.tools
                ) {
                  event.system.splice(
                    0,
                    event.system.length,
                    ...boundChild.cachedForkContext.system.map((s) => ({ type: "text" as const, text: s.text }))
                  )
                  const exactTools: typeof event.tools = {}
                  for (const k of Object.keys(boundChild.cachedForkContext.tools).sort()) {
                    exactTools[k] = structuredClone(boundChild.cachedForkContext.tools[k]!)
                  }
                  event.tools = exactTools
                  appliedSameModelCacheExactFork = true
                }
              }

              if (!appliedSameModelCacheExactFork && isSpecialist && roleLower !== "worker") {
                const specialistSys =
                  roleLower === "explore"
                    ? buildExploreSubagentSystemPrompt({ cwd: st.cwd })
                    : roleLower === "past_chat"
                      ? buildPastChatSubagentSystemPrompt({ projectsDir: projectsRootForAgents })
                      : roleLower === "verify"
                        ? buildVerifySubagentSystemPrompt({ cwd: st.cwd })
                        : buildCoordinatorSystemPrompt({ cwd: st.cwd, modelIdentity })
                event.system.splice(0, event.system.length, {
                  type: "text",
                  text: specialistSys
                })
                const allow = capabilityProfile.staticToolAllowlist
                const specialistTools: typeof event.tools = {}
                for (const name of Object.keys(event.tools).sort()) {
                  if (!allow.has(name)) continue
                  specialistTools[name] = event.tools[name]!
                }
                event.tools = specialistTools
              } else if (!appliedSameModelCacheExactFork && isLocalQwen) {
                const reasoningSeverity = detectReasoningRepeatSeverity(event.messages)
                const effectiveLevel: 0 | 1 | 2 =
                  st.samplingRepeatBumpLevel >= 2 || reasoningSeverity >= 2
                    ? 2
                    : st.samplingRepeatBumpLevel >= 1 || reasoningSeverity >= 1
                      ? 1
                      : 0
                options.onSamplingRepeatBumpChange?.(event.sessionID, effectiveLevel > 0, effectiveLevel)

                // Replace OpenCode's verbose default system prompt (Code Mode / skills / volatile date)
                // with the frozen < 2.2 KB local prompt for SWA recency & KV prefix cache stability (#14250).
                event.system.splice(0, event.system.length, {
                  type: "text",
                  text: st.frozenPrefixBaseline.customSysPrompt
                })
                // Prune Code Mode / subagent / skill / external MCP schemas and freeze the Turn-1
                // static tool set so mid-session MCP/connector reloads never mutate `event.tools` (#14645).
                const hasShellInTools = Object.prototype.hasOwnProperty.call(event.tools, "shell")
                const frozenAllow = cfg.prefixFreeze ? st.frozenPrefixBaseline?.frozenToolNames : undefined
                const allowedNames = frozenAllow
                  ? [...frozenAllow].sort()
                  : selectLocalQwenStaticToolNames(Object.keys(event.tools), {
                      hasShellInTools,
                      usePatchTool,
                      roleLower,
                      isAgentQ,
                      contextTokens: active.contextTokens,
                      dynamicToolsEnabled: cfg.dynamicTools,
                      includeDelegateAgentTool:
                        st.frozenPrefixBaseline?.includeDelegateAgentTool === true,
                      includeGitHubTools:
                        st.frozenPrefixBaseline?.includeGitHubTools === true,
                      isExternalTargetId: (n) => dynamicRegistry.isExternalTargetId(n)
                    })
                const filteredTools: typeof event.tools = {}
                for (const name of allowedNames) {
                  if (Object.prototype.hasOwnProperty.call(event.tools, name)) {
                    filteredTools[name] = event.tools[name]!
                  }
                }
                if (cfg.prefixFreeze && st.frozenPrefixBaseline && !st.frozenPrefixBaseline.frozenToolNames) {
                  st.frozenPrefixBaseline = {
                    ...st.frozenPrefixBaseline,
                    frozenToolNames: new Set(Object.keys(filteredTools))
                  }
                }
                event.tools = filteredTools
              } else if (!appliedSameModelCacheExactFork) {
                if (cfg.dynamicTools) {
                  stripOpenCodeCodeModeSection(event.system)
                }
                event.system.push({ type: "text", text: st.frozenPrefixBaseline.customSysPrompt })
                const includeAckTool =
                  cfg.ackNotification &&
                  roleLower !== "worker" &&
                  (active.providerID === OPENAGENTS_PROVIDER_ID ||
                    modelRefId.toLowerCase().includes("gemini"))
                const hasShellInTools = Object.prototype.hasOwnProperty.call(event.tools, "shell")
                // Canonicalize tool declaration ordering across steps/turns and freeze Turn-1 static
                // core so mid-session connector refreshes never mutate `event.tools` (#14252, #14645).
                const frozenCloudAllow = cfg.prefixFreeze
                  ? st.frozenPrefixBaseline?.frozenToolNames
                  : undefined
                const sortedTools: typeof event.tools = {}
                if (frozenCloudAllow) {
                  for (const name of [...frozenCloudAllow].sort()) {
                    if (Object.prototype.hasOwnProperty.call(event.tools, name)) {
                      sortedTools[name] = event.tools[name]!
                    }
                  }
                } else {
                  for (const name of Object.keys(event.tools).sort()) {
                    if (name.startsWith("__oa_container_")) continue
                    if (name.startsWith("lsp_")) continue
                    if (dynamicRegistry.isExternalTargetId(name)) continue
                    if (name === "bash" && hasShellInTools) continue
                    if (usePatchTool && (name === "edit" || name === "write")) continue
                    if (!usePatchTool && name === "patch") continue
                    if (roleLower === "worker" && (name === "question" || name === "subagent")) continue
                    if (name === ACK_NOTIFICATION_TOOL_NAME && !includeAckTool) continue
                    if (name === Q_LEDGER_TOOL_NAME) continue
                    if (name === DELEGATE_AGENT_TOOL_NAME) {
                      if (st.frozenPrefixBaseline?.includeDelegateAgentTool === true) {
                        sortedTools[name] = event.tools[name]!
                      }
                      continue
                    }
                    if (isGitHubToolName(name)) {
                      if (st.frozenPrefixBaseline?.includeGitHubTools === true) {
                        sortedTools[name] = event.tools[name]!
                      }
                      continue
                    }
                    if (cfg.dynamicTools) {
                      if (!TIER1_STATIC_CORE_TOOLS.has(name)) continue
                    } else if (name === GET_DYNAMIC_TOOLS_NAME || name === CALL_DYNAMIC_TOOL_NAME) {
                      continue
                    }
                    sortedTools[name] = event.tools[name]!
                  }
                  if (cfg.prefixFreeze && st.frozenPrefixBaseline) {
                    st.frozenPrefixBaseline = {
                      ...st.frozenPrefixBaseline,
                      frozenToolNames: new Set(Object.keys(sortedTools))
                    }
                  }
                }
                event.tools = sortedTools
              }

              let maskedCount = 0
              let extraPromptChars = 0
              let computedExtraPromptChars = false

              // Snapshot raw message array prior to harness context transforms so multi-epoch
              // speculative compaction cutovers can validate raw prefix digests across steps (#14254).
              const rawPreTransformMessages = event.messages.slice()
              let priorRawCutoverBase = 0
              if (st.activeSpeculativeCutover !== null) {
                const cutover = st.activeSpeculativeCutover
                const firstText = event.messages.length > 0 ? extractMessagePrimaryText(event.messages[0]) : ""
                if (firstText.startsWith("<conversation-checkpoint>")) {
                  priorRawCutoverBase = 0
                } else if (
                  event.messages.length >= cutover.rawSnapshotCount &&
                  computeCompactionPrefixDigest(event.messages, cutover.rawSnapshotCount) ===
                    cutover.rawPrefixDigest
                ) {
                  const checkpointMsg = buildContextCheckpointMessage(
                    cutover.checkpointText,
                    event.messages[0]
                  )
                  const tail = event.messages.slice(cutover.rawSnapshotCount)
                  event.messages.splice(0, event.messages.length, checkpointMsg, ...tail)
                  priorRawCutoverBase = Math.max(0, cutover.rawSnapshotCount - 1)
                } else {
                  st.activeSpeculativeCutover = null
                  st.compactionEpoch += 1
                  st.lastPrefixFingerprint = null
                }
              }

              // Prepend session-frozen `<session_context>` (git snapshot + session paths, relocated out of
              // `event.system` so cross-session `Snapshot A` mmap hits 100%, #14645) prior to `<step_zero_briefing>`.
              if (
                !isScoutRole &&
                st.activeSpeculativeCutover === null &&
                st.frozenPrefixBaseline?.frozenInitialSessionContextBlock &&
                event.messages.length > 0
              ) {
                event.messages[0] = prependInitialSessionContextToFirstMessage(
                  event.messages[0]!,
                  st.frozenPrefixBaseline.frozenInitialSessionContextBlock
                )
              }

              // Freeze Epoch-0 `<step_zero_briefing>` onto `event.messages[0]` across every step
              // prior to the first Epoch Recompile (`prefixInvalidations === 0`, #14377).
              if (
                isAgentQ &&
                !isScoutRole &&
                st.activeSpeculativeCutover === null &&
                st.qSymbolic !== null &&
                st.qSymbolic.stepZeroBriefing &&
                event.messages.length > 0
              ) {
                event.messages[0] = prependStepZeroBriefingToFirstMessage(
                  event.messages[0]!,
                  st.qSymbolic.stepZeroBriefing
                )
              }

              // Re-apply sticky Stage-1 zero-LLM `toolResultPruner` slice on Agent Q (#14376)
              // so post-prune turns inside the epoch keep 100% identical prefix bytes (`prefixInvalidations === 0`).
              if (
                isAgentQ &&
                st.qSymbolic !== null &&
                st.qSymbolic.stage1PrunedRawCount > 0 &&
                event.messages.length >= st.qSymbolic.stage1PrunedRawCount
              ) {
                const frozenSlice = event.messages.slice(0, st.qSymbolic.stage1PrunedRawCount)
                const rePruned = pruneOpenCodeMessagesToolResults(frozenSlice, {
                  keepRecentToolMessages: 1,
                  minPruneChars: 320
                })
                if (rePruned.prunedPartsCount > 0) {
                  event.messages.splice(0, st.qSymbolic.stage1PrunedRawCount, ...rePruned.messages)
                }
              }

              // Intra-epoch `Snapshot B` immutability (#14376): skip mid-epoch ObsMask on Agent Q
              // so recurrent `GDN + QSA` prefix bytes `[0..N_tail]` remain 100% untouched until an Epoch Boundary.
              if (cfg.obsMask && !isAgentQ) {
                const systemChars = event.system.reduce(
                  (acc, part) => acc + (typeof part.text === "string" ? part.text.length : 0),
                  0
                )
                const toolsChars = estimateMessageChars(event.tools)
                extraPromptChars = systemChars + toolsChars
                computedExtraPromptChars = true
                // Hold off starting a new ObsMask epoch while a speculative compaction snapshot is
                // active in [startRatio, persistRatio) so the active prompt prefix stays 100% intact.
                const holdNewObsMaskEpoch = Boolean(
                  speculativeOrchestrator?.hasActiveSnapshot(event.sessionID)
                )
                maskedCount = applyStickyBreakEvenObsMask(event.messages, st, {
                  cacheCPct: cfg.obsMaskCacheCPct,
                  providerID: active.providerID,
                  activeCtxTokens: active.contextTokens,
                  extraPromptChars,
                  onlyReapplyExisting: holdNewObsMaskEpoch
                })
                if (maskedCount > 0) {
                  diag.obsMasks += maskedCount
                }
              }

              // Re-apply previously emitted sticky context deltas onto their original message indices
              // (after ObsMask so active verified-memory / pinned-context deltas are never masked out),
              // then emit a new tail <context_delta> iff context changed since lastEmittedContextState (#14250).
              for (let i = st.stickyContextDeltas.length - 1; i >= 0; i--) {
                if (st.stickyContextDeltas[i]!.msgIndex >= event.messages.length) {
                  st.stickyContextDeltas.splice(i, 1)
                }
              }
              for (const entry of st.stickyContextDeltas) {
                event.messages[entry.msgIndex] = appendDeltaToContextMessage(
                  event.messages[entry.msgIndex]!,
                  entry.deltaBlock
                )
              }

              const currentSnapshot: ContextDeltaSnapshot = {
                activeMemory: activeMemorySection,
                pinnedContext: currentPinnedContext,
                timezone: currentTimezone,
                dynamicCatalog: currentDynamicCatalog
              }
              if (st.lastEmittedContextState !== null) {
                const prevCatalog = (st.lastEmittedContextState.dynamicCatalog ?? "").trim()
                const deltaBlock = buildContextDeltaReminder(st.lastEmittedContextState, currentSnapshot)
                if (deltaBlock.length > 0) {
                  const targetIdx = findLastContextTailMessageIndex(event.messages)
                  if (targetIdx >= 0) {
                    event.messages[targetIdx] = appendDeltaToContextMessage(
                      event.messages[targetIdx]!,
                      deltaBlock
                    )
                    st.stickyContextDeltas.push({ msgIndex: targetIdx, deltaBlock })
                    if (prevCatalog !== currentDynamicCatalog.trim()) {
                      diag.dynamicCatalogUpdatesEmitted += 1
                    }
                     st.lastEmittedContextState = currentSnapshot
                     diag.contextDeltasEmitted += 1
                   }
                 }
               }

              // Agent Q Contract 8.1: emit append-only `<context_delta>` budget objective on the tail message
              // whenever `budgetMode` initializes or transitions (`thorough | fast | minimal-actions`), mutating zero prefix bytes.
              if (
                isAgentQ &&
                !isScoutRole &&
                st.qSymbolic !== null &&
                st.qSymbolic.lastEmittedBudgetMode !== st.qSymbolic.budgetMode
              ) {
                const targetIdx = findLastContextTailMessageIndex(event.messages)
                if (targetIdx >= 0) {
                  const modeDelta = formatQBudgetModeDeltaBlock(st.qSymbolic.budgetMode)
                  event.messages[targetIdx] = appendDeltaToContextMessage(
                    event.messages[targetIdx]!,
                    modeDelta
                  )
                  st.stickyContextDeltas.push({ msgIndex: targetIdx, deltaBlock: modeDelta })
                  st.qSymbolic.lastEmittedBudgetMode = st.qSymbolic.budgetMode
                  diag.contextDeltasEmitted += 1
                }
              }

              // Sovereign External Delegation `Snapshot B` continuity (#14405):
              // When external delegates (`antigravity`, `claude`) are toggled mid-session, emit an
              // append-only `<context_delta>` on the tail message without mutating `event.system` or `event.tools`
              // (`prefixInvalidations === 0`), while `call_dynamic_tool` / `resolveDirectOffloadedTool` dispatches immediately.
              if (
                !isScoutRole &&
                st.lastEmittedDelegatesKey !== null &&
                st.lastEmittedDelegatesKey !== currentDelegatesKey
              ) {
                const targetIdx = findLastContextTailMessageIndex(event.messages)
                if (targetIdx >= 0) {
                  const delStatusText =
                    activeExternalDelegates.length > 0
                      ? `Active sovereign coding delegates: ${activeExternalDelegates.join(", ")}. Invoke \`delegate_agent\` (or \`call_dynamic_tool\` with \`toolName: "delegate_agent"\`) to dispatch isolated worktree coding/review subtasks.`
                      : "External coding delegates (`antigravity`, `claude`) are now disabled for this session."
                  const delDeltaBlock = `<context_delta>\n[External Delegates Updated]\n${delStatusText}\n</context_delta>`
                  event.messages[targetIdx] = appendDeltaToContextMessage(
                    event.messages[targetIdx]!,
                    delDeltaBlock
                  )
                  st.stickyContextDeltas.push({ msgIndex: targetIdx, deltaBlock: delDeltaBlock })
                  st.lastEmittedDelegatesKey = currentDelegatesKey
                  diag.contextDeltasEmitted += 1
                }
              }

              if (
                !isScoutRole &&
                st.lastEmittedGitHubKey !== null &&
                st.lastEmittedGitHubKey !== currentGitHubKey
              ) {
                const targetIdx = findLastContextTailMessageIndex(event.messages)
                if (targetIdx >= 0) {
                  const ghLoginLabel = activeGitHubAuth?.login?.trim()
                    ? ` (@${activeGitHubAuth.login.trim()})`
                    : ""
                  const ghStatusText = includeGitHubTools
                    ? `GitHub connector enabled${ghLoginLabel}. Direct GitHub tools are now available: ${GITHUB_TOOL_NAMES.join(", ")}.`
                    : "GitHub connector disconnected. `github_*` tools are now disabled for this session."
                  const ghDeltaBlock = `<context_delta>\n[GitHub Connector Updated]\n${ghStatusText}\n</context_delta>`
                  event.messages[targetIdx] = appendDeltaToContextMessage(
                    event.messages[targetIdx]!,
                    ghDeltaBlock
                  )
                  st.stickyContextDeltas.push({ msgIndex: targetIdx, deltaBlock: ghDeltaBlock })
                  st.lastEmittedGitHubKey = currentGitHubKey
                  diag.contextDeltasEmitted += 1
                }
              }

              // Inject explicit steering cue when the previous `write`/`edit`/`patch` tool call truncated
              // mid-SSE stream before `finish_reason` (#14374), preventing 5x monolithic retry loops.
              st.checkStoredTruncationNextContext = false
              let emittedTruncationRecoveryThisStep = false
              if (!isScoutRole) {
                const truncatedWriteFailure =
                  detectLatestTruncatedWriteToolFailure(event.messages) ??
                  (storedSessionItems.length > 0
                    ? detectLatestTruncatedWriteToolFailure(storedSessionItems)
                    : null)
                if (
                  truncatedWriteFailure &&
                  !st.emittedTruncationRecoveryKeys.has(truncatedWriteFailure.failureKey)
                ) {
                  const targetIdx = findLastContextTailMessageIndex(event.messages)
                  if (targetIdx >= 0) {
                    st.emittedTruncationRecoveryKeys.add(truncatedWriteFailure.failureKey)
                    const existingTailJson = JSON.stringify(event.messages[targetIdx] ?? "")
                    if (!existingTailJson.includes("[Stream Truncation Recovery]")) {
                      const recoveryBlock = formatStreamTruncationRecoveryReminder()
                      event.messages[targetIdx] = appendDeltaToContextMessage(
                        event.messages[targetIdx]!,
                        recoveryBlock
                      )
                      st.stickyContextDeltas.push({ msgIndex: targetIdx, deltaBlock: recoveryBlock })
                      emittedTruncationRecoveryThisStep = true
                      diag.toolPulseCues += 1
                    }
                  }
                }
              }

              // Delayed coalesced long-reasoning reminder: zero mutation of `event.system` (tail delta only)
              if (!isLocalQwen && cfg.longReasoningThresholdTokens > 0) {
                const latestStepReasoning = options.consumeLatestStepReasoningTokens?.(event.sessionID)
                if (latestStepReasoning !== undefined || st.longReasoningState !== null) {
                  const lrStep = advanceLongReasoningReminder(
                    st.longReasoningState,
                    latestStepReasoning,
                    {
                      enabled: true,
                      thresholdTokens: cfg.longReasoningThresholdTokens,
                      delayCalls: cfg.longReasoningDelayCalls
                    }
                  )
                  st.longReasoningState = lrStep.nextState
                  if (lrStep.emitNow) {
                    const targetIdx = findLastContextTailMessageIndex(event.messages)
                    if (targetIdx >= 0) {
                      const reminderBlock = formatLongReasoningReminderBlock()
                      event.messages[targetIdx] = appendDeltaToContextMessage(
                        event.messages[targetIdx]!,
                        reminderBlock
                      )
                      st.stickyContextDeltas.push({ msgIndex: targetIdx, deltaBlock: reminderBlock })
                      diag.longReasoningReminders += 1
                    }
                  }
                }
              }

              if (!computedExtraPromptChars) {
                const systemChars = event.system.reduce(
                  (acc, part) => acc + (typeof part.text === "string" ? part.text.length : 0),
                  0
                )
                const toolsChars = estimateMessageChars(event.tools)
                extraPromptChars = systemChars + toolsChars
                computedExtraPromptChars = true
              }
              let msgChars = 0
              for (let i = 0; i < event.messages.length; i++) {
                msgChars += estimateMessageChars(event.messages[i]!)
              }
              let estimatedPromptTokens = estimateTextTokens(extraPromptChars + msgChars)

              // Agent Q Epoch-Compiled Context (#14376, `symbolic-reasoning-lessons.md` §2 & Contract 1):
              // Fires ONLY at explicit epoch boundaries:
              //   (a) subgoal `verified_locked`, (b) active hypothesis falsified, or (c) pressure >= `cfg.qEpochPressureRatio`.
              if (isAgentQ && !isScoutRole && st.qSymbolic !== null && event.messages.length > 2) {
                const qSym = st.qSymbolic
                const pressureRatio =
                  active.contextTokens > 0 ? estimatedPromptTokens / active.contextTokens : 0
                const epochReason =
                  qSym.pendingEpochBoundaryReason ??
                  (pressureRatio >= cfg.qEpochPressureRatio ? "pressure_threshold" : null)

                if (epochReason !== null) {
                  // Stage 1: Model-free `< 5 ms` `toolResultPruner` (`0` LLM calls).
                  const stage1 = pruneOpenCodeMessagesToolResults(event.messages, {
                    keepRecentToolMessages: 1,
                    minPruneChars: 320
                  })
                  let postStage1Chars = 0
                  for (let i = 0; i < stage1.messages.length; i++) {
                    postStage1Chars += estimateMessageChars(stage1.messages[i]!)
                  }
                  const postStage1Tokens = estimateTextTokens(extraPromptChars + postStage1Chars)
                  const postStage1Ratio =
                    active.contextTokens > 0 ? postStage1Tokens / active.contextTokens : 0

                  if (
                    epochReason === "pressure_threshold" &&
                    stage1.prunedPartsCount > 0 &&
                    postStage1Ratio <= Math.min(DEFAULT_Q_POST_PRUNE_RELIEF_RATIO, cfg.qEpochPressureRatio * 0.85)
                  ) {
                    event.messages.splice(0, event.messages.length, ...stage1.messages)
                    qSym.stage1PrunedRawCount = stage1.messages.length
                    qSym.zeroLlmToolPrunes += 1
                    qSym.pendingEpochBoundaryReason = null
                    diag.qZeroLlmToolPrunes += 1
                    st.compactionEpoch += 1
                    st.lastPrefixFingerprint = null
                    msgChars = postStage1Chars
                    estimatedPromptTokens = postStage1Tokens
                  } else {
                    // Stage 2: Full Epoch Recompile out of Schema-validated `QSymbolicStateLedger` + working-set restore.
                    const cutIdx = findBalancedEpochCutoverIndex(event.messages, 3)
                    if (cutIdx > 0) {
                      const syncedLedger = syncSymbolicLedgerFromSession({
                        runtime: qSym,
                        cwd: st.cwd,
                        sessionsRoot: sessionsRootForQ,
                        sessionID: sidStr,
                        originalUserGoal: st.originalUserGoal,
                        latestUserTurnText: st.latestUserTurnText,
                        userSecurityConstraints: st.userSecurityConstraints,
                        trackedFiles: [...st.trackedFiles.values()],
                        trackedCmds: st.trackedCmds,
                        seq: st.seq
                      })
                      const compactSlice = convertSessionMessagesToCompactable(
                        event.messages.slice(0, cutIdx)
                      )
                      const wsBuilt = buildCompactBenchSummary({
                        messages: compactSlice,
                        cwd: st.cwd,
                        trackedFiles: [...st.trackedFiles.values()],
                        trackedCmds: st.trackedCmds,
                        editEpoch: st.editEpoch,
                        includeMemTrace: cfg.memTrace,
                        includeWorkingSet: cfg.postCompactRestore,
                        contextWindowTokens: active.contextTokens,
                        pinnedUserGoal: st.originalUserGoal || st.latestUserTurnText || undefined,
                        pinnedUserConstraints: st.userSecurityConstraints,
                        initialDirtyPaths: st.initialDirtyPaths ?? undefined,
                        isForkChild: st.isForkChild
                      })
                      const nextEpochNum = qSym.epochRecompiles + 1
                      const checkpointText = formatEpochCompiledCheckpointText(
                        syncedLedger,
                        wsBuilt.summary,
                        epochReason,
                        nextEpochNum
                      )
                      const checkpointMsg = buildContextCheckpointMessage(
                        checkpointText,
                        event.messages[0]
                      )
                      const preservedTail = event.messages.slice(cutIdx)
                      const nextRawSnapshotCount = Math.min(
                        rawPreTransformMessages.length,
                        priorRawCutoverBase + cutIdx
                      )
                      st.activeSpeculativeCutover = {
                        rawSnapshotCount: nextRawSnapshotCount,
                        rawPrefixDigest: computeCompactionPrefixDigest(
                          rawPreTransformMessages,
                          nextRawSnapshotCount
                        ),
                        checkpointText
                      }
                      event.messages.splice(0, event.messages.length, checkpointMsg, ...preservedTail)

                      const nextSticky: typeof st.stickyContextDeltas = []
                      for (const entry of st.stickyContextDeltas) {
                        if (entry.msgIndex >= cutIdx) {
                          nextSticky.push({
                            msgIndex: entry.msgIndex - cutIdx + 1,
                            deltaBlock: entry.deltaBlock
                          })
                        }
                      }
                      st.stickyContextDeltas.splice(0, st.stickyContextDeltas.length, ...nextSticky)

                      qSym.stage1PrunedRawCount = 0
                      qSym.epochRecompiles = nextEpochNum
                      qSym.pendingEpochBoundaryReason = null
                      diag.qEpochRecompiles += 1
                      diag.compactions += 1
                      diag.memTraceDrifts += wsBuilt.driftCount
                      diag.workingSetRestores += wsBuilt.restoredFiles
                      st.lastCompactionTurn = st.contextTurnCount
                      st.compactionEpoch += 1
                      st.lastPrefixFingerprint = null

                      msgChars = 0
                      for (let i = 0; i < event.messages.length; i++) {
                        msgChars += estimateMessageChars(event.messages[i]!)
                      }
                      estimatedPromptTokens = estimateTextTokens(extraPromptChars + msgChars)
                    } else {
                      qSym.pendingEpochBoundaryReason = null
                    }
                  }
                }
              }

              // Two-threshold speculative background compaction (#14254):
              //   - [startRatio, persistRatio): non-blocking background snapshot; active prefix untouched.
              //   - >= persistRatio with ready valid snapshot: < 50ms atomic cutover preserving tail K+1..N.
              //   (Skip on Agent Q, which runs deterministic Epoch-Compiled `QSymbolicStateLedger` above, #14376.)
              const runSpeculativeHere =
                !isAgentQ &&
                speculativeOrchestrator !== null &&
                cfg.compactPreserve &&
                (!isPsionic || active.contextTokens > 32_768 || options.speculativeCompaction !== undefined)
              if (runSpeculativeHere) {
                const specOutcome = speculativeOrchestrator.evaluateContextStep({
                  sessionId: event.sessionID,
                  messages: event.messages,
                  toCompactable: (msgs) => convertSessionMessagesToCompactable(msgs),
                  buildCheckpointMessage: (txt, tpl) => buildContextCheckpointMessage(txt, tpl),
                  estimatedPromptTokens,
                  contextWindowTokens: active.contextTokens,
                  cwd: st.cwd,
                  trackedFiles: [...st.trackedFiles.values()],
                  trackedCmds: st.trackedCmds,
                  editEpoch: st.editEpoch,
                  includeMemTrace: cfg.memTrace,
                  includeWorkingSet: cfg.postCompactRestore,
                  pinnedUserGoal: st.latestUserTurnText || st.originalUserGoal || undefined,
                  pinnedUserConstraints: st.userSecurityConstraints,
                  initialDirtyPaths: st.initialDirtyPaths ?? undefined,
                  diagnostics: diag
                })

                if (specOutcome.action === "committed_cutover") {
                  const nextRawSnapshotCount = Math.min(
                    rawPreTransformMessages.length,
                    priorRawCutoverBase + specOutcome.snapshotCount
                  )
                  st.activeSpeculativeCutover = {
                    rawSnapshotCount: nextRawSnapshotCount,
                    rawPrefixDigest: computeCompactionPrefixDigest(
                      rawPreTransformMessages,
                      nextRawSnapshotCount
                    ),
                    checkpointText: specOutcome.wrappedCheckpoint
                  }
                  event.messages.splice(0, event.messages.length, ...specOutcome.messages)

                  // Shift sticky tail deltas that belong to preserved tail messages [K..N).
                  const nextSticky: typeof st.stickyContextDeltas = []
                  for (const entry of st.stickyContextDeltas) {
                    if (entry.msgIndex >= specOutcome.snapshotCount) {
                      nextSticky.push({
                        msgIndex: entry.msgIndex - specOutcome.snapshotCount + 1,
                        deltaBlock: entry.deltaBlock
                      })
                    }
                  }
                  st.stickyContextDeltas.splice(0, st.stickyContextDeltas.length, ...nextSticky)

                  st.maskedCallStubs.clear()
                  st.lastObsMaskTurn = -100
                  st.lastCompactionTurn = st.contextTurnCount
                  st.justCompactedPendingCheck = true
                  st.compactionEpoch += 1
                  st.lastPrefixFingerprint = null
                  diag.compactions += 1
                  diag.memTraceDrifts += specOutcome.driftCount
                  diag.workingSetRestores += specOutcome.restoredFiles

                  msgChars = 0
                  for (let i = 0; i < event.messages.length; i++) {
                    msgChars += estimateMessageChars(event.messages[i]!)
                  }
                  estimatedPromptTokens = estimateTextTokens(extraPromptChars + msgChars)
                }
              }

              const currentFp = computePromptPrefixFingerprint({
                compactionEpoch: st.compactionEpoch,
                providerId: active.providerID,
                modelId: modelRefId,
                system: event.system,
                tools: event.tools as unknown as Readonly<Record<string, unknown>>,
                messages: event.messages
              })
              if (
                st.lastPrefixFingerprint !== null &&
                st.lastPrefixFingerprint.compactionEpoch === currentFp.compactionEpoch &&
                st.lastPrefixFingerprint.providerId === currentFp.providerId
              ) {
                const prefixDiff = diffPromptPrefixFingerprints(st.lastPrefixFingerprint, currentFp)
                const isIntentionalObsMaskOnly =
                  maskedCount > 0 &&
                  prefixDiff.causes.length === 1 &&
                  prefixDiff.causes[0] === "message_rewritten"
                const isExplicitModelSwitchOnly =
                  prefixDiff.causes.length === 1 && prefixDiff.causes[0] === "model_switch"
                const isIntentionalTruncationRecoveryOnly =
                  emittedTruncationRecoveryThisStep &&
                  prefixDiff.causes.length === 1 &&
                  prefixDiff.causes[0] === "message_rewritten"
                if (
                  prefixDiff.invalidated &&
                  !isIntentionalObsMaskOnly &&
                  !isExplicitModelSwitchOnly &&
                  !isIntentionalTruncationRecoveryOnly
                ) {
                  diag.prefixInvalidations += 1
                  diag.lastPrefixInvalidationCauses = prefixDiff.causes
                }
              }
              st.lastPrefixFingerprint = currentFp
              st.lastSentParentForkSnapshot = {
                providerID: active.providerID,
                modelID: modelRefId,
                system: event.system.map((s) => ({
                  type: "text" as const,
                  text: typeof s.text === "string" ? s.text : ""
                })),
                tools: structuredClone(
                  event.tools as unknown as Record<string, { description: string; input: unknown }>
                ),
                messages: event.messages.map((m) => structuredClone(m))
              }

              st.lastEstimatedPromptTokens = estimatedPromptTokens
              // Layer-2 Role C (`working_set_compactor`) off-critical-path 65% context-fill shadow evaluation (#14272):
              // Runs at most once per compaction epoch with zero message or prefix mutation (`prefixInvalidations === 0`).
              if (
                rt.sidecarCoordinator.getMode() !== "off" &&
                active.contextTokens > 0 &&
                estimatedPromptTokens / active.contextTokens >= 0.65 &&
                st.sidecarLastAsyncCompactorEpoch !== st.compactionEpoch
              ) {
                st.sidecarLastAsyncCompactorEpoch = st.compactionEpoch
                const compactorMode = rt.sidecarCoordinator.getRoleEffectiveMode("working_set_compactor")
                const validated = validateWorkingSetCompactorDraftWithMemTrace({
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
                  stepOrTurn: st.contextTurnCount,
                  summary: `async_65pct_shadow validated=${validated.verifiedFindings.length}, dropped=${validated.droppedHallucinatedPaths.length}`,
                  prediction: {
                    trigger: "context_65pct",
                    fillRatio: Math.round((estimatedPromptTokens / active.contextTokens) * 1000) / 1000,
                    verifiedCount: validated.verifiedFindings.length,
                    droppedHallucinatedPaths: validated.droppedHallucinatedPaths,
                    estimatedTokens: validated.estimatedTokens
                  }
                })
              }
              {
                const fullSystemText = event.system
                  .map((p) => (typeof p.text === "string" ? p.text : ""))
                  .join("\n\n")
                const firstMsgText =
                  event.messages.length > 0 ? extractMessagePrimaryText(event.messages[0]) : ""
                const hasSummaryHead = firstMsgText.startsWith("<conversation-checkpoint>")
                const summaryChars = hasSummaryHead ? estimateMessageChars(event.messages[0]!) : 0
                const convChars = Math.max(0, msgChars - summaryChars)
                diag.promptTokenBreakdown = computePromptTokenBreakdown({
                  systemPromptText: fullSystemText,
                  toolsJsonText: JSON.stringify(event.tools ?? {}),
                  mcpCatalogText: currentDynamicCatalog,
                  summarizedConversationText: summaryChars > 0 ? "x".repeat(summaryChars) : "",
                  conversationText: convChars > 0 ? "x".repeat(convChars) : ""
                })
              }

              if (st.justCompactedPendingCheck) {
                st.justCompactedPendingCheck = false
                const postTarget = Math.min(
                  COMPACTION_32K_POST_TARGET_TOKENS,
                  Math.floor(active.contextTokens * 0.55)
                )
                if (isPsionic && active.contextTokens <= 32_768 && estimatedPromptTokens > postTarget) {
                  diag.compactionOvershootWarnings += 1
                  overshootWarning = `[oa-harness] post-compaction prompt overshoot on ${active.providerID} (${estimatedPromptTokens} est. tok > target ${postTarget} / ${active.contextTokens} ctx)`
                }
              }
              })
              if (overshootWarning) {
                yield* Effect.logWarning(overshootWarning)
              }
            }),
          providerHookFilter
        )

        // 6. Compaction hook: Compact-Bench (`2610.31710` SHIP) + MemTrace (`2610.04838`) + Working-Set Restore (`#14176`)
  })
