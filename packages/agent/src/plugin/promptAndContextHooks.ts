import { Model, Plugin } from "@opencode/plugin/effect"
import { Effect } from "effect"
import {
  SEARCH_CONVERSATIONS_TOOL_NAME
} from "../conversationSearch.ts"
import {
  CALL_DYNAMIC_TOOL_NAME,
  GET_DYNAMIC_TOOLS_NAME,
  PROGRAMMATIC_BATCH_TOOL_NAME,
  stripOpenCodeCodeModeSection,
  TIER1_STATIC_CORE_TOOLS
} from "../dynamicTools.ts"
import {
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
  formatLongReasoningReminderBlock,
  formatStreamTruncationRecoveryReminder,
  isForkChildSession,
  isGoalModePrompt,
  isPatchEditingModel,
  isTruncatedStreamError,
  resolveAgentCapabilityProfile,
  resolveHarnessModelIdentity,
  resolveSessionTieredModelRoute,
  sanitizeUserGoalText,
  stabilizePsionicSessionDate
} from "../oaHarnessCore.ts"
import { OPENAGENTS_PROVIDER_ID } from "../neonProviderPlugin.ts"
import { PSIONIC_PROVIDER_ID } from "../psionicProviderPlugin.ts"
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
    clearHaltedTurnState,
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
            clearHaltedTurnState(st)
            // Keep level-1 anti-loop sampling carried over into the next turn after a loop halt
            // so replying "keep going" doesn't snap straight back into the same induction groove.
            const nextBumpLevel: 0 | 1 | 2 = st.carryOverRepeatBumpAfterHalt ? 1 : 0
            setRepeatBumpLevel(event.sessionID, st, nextBumpLevel)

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
              const storedSessionItems: ReadonlyArray<unknown> =
                preSt.checkStoredTruncationNextContext && typeof ctx.session?.context === "function"
                  ? yield* ctx.session
                      .context({ sessionID: event.sessionID })
                      .pipe(Effect.catch(() => Effect.succeed([] as ReadonlyArray<unknown>)))
                  : []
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

              // If a prior turn halted via FireLoop and a fresh user or synthetic background-job
              // message woke the session without going through the `prompt` hook, clear the stale
              // halt latch immediately so the new turn's valid commands are never killed on step 1.
              if (st.fireLoopHaltedReason !== null && event.messages.length > 0) {
                const lastMsg = event.messages[event.messages.length - 1]
                if (lastMsg && lastMsg.role === "user") {
                  clearHaltedTurnState(st)
                }
              }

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
              const isScoutRole = roleLower === "explore" || roleLower === "past_chat"
              const isSpecialist = isSpecialistAgentRole(roleLower)

              const isPsionic = active.providerID === PSIONIC_PROVIDER_ID
              const includeWorkspaceDumps = !isScoutRole && (!isPsionic || active.contextTokens > 16_384)

              // Cache session-start multi-repo & git snapshots ONCE per session so the static prefix stays byte-stable
              // (omitted on `explore` / `past_chat` scouts to keep scout prompts strictly < 800 tokens, #14266).
              if (includeWorkspaceDumps && cfg.multiRepoDiscovery && st.staticMultiRepoSection === null) {
                st.staticMultiRepoSection = discoverMultiRepoWorkspaceSection(st.cwd)
              }
              if (includeWorkspaceDumps && cfg.gitSnapshot && st.staticGitSnapshotSection === null) {
                st.staticGitSnapshotSection = captureCacheStableGitSnapshot(st.cwd)
              }
              if (!isScoutRole && !isPsionic && cfg.workspaceIndex && st.staticLandmarkSection === null) {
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
              const currentDynamicCatalog =
                !isScoutRole && !isPsionic && cfg.dynamicTools
                  ? dynamicRegistry.buildCatalogSection({ omitOnDemandBatchFromSystem: true })
                  : ""
              if (!isPsionic && cfg.dynamicTools && st.lastProjectedMcpDigest !== currentDynamicCatalog) {
                st.lastProjectedMcpDigest = currentDynamicCatalog
                const projectedNs = dynamicRegistry.exportProjectedNamespaces()
                if (projectedNs.length > 0) {
                  try {
                    projectMcpCatalogToDisk({
                      sessionId: event.sessionID,
                      namespaces: projectedNs,
                      sessionsRoot: resolveOpenAgentsSessionsRoot(options.sessionsDir)
                    })
                  } catch {
                    // Disk MCP projection must never disrupt context assembly.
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

              const contextTier = isPsionic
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
                const baseSysPrompt = isPsionic
                  ? buildCompactLocalCodingSystemPrompt({
                      cwd: st.cwd,
                      modelIdentity,
                      contextTokens: active.contextTokens,
                      multiRepoSection: includeWorkspaceDumps ? (st.staticMultiRepoSection ?? "") : "",
                      gitSnapshotSection: includeWorkspaceDumps ? (st.staticGitSnapshotSection ?? "") : "",
                      pinnedContext: currentPinnedContext,
                      activeMemorySection,
                      terminalsDir: includeWorkspaceDumps ? sessionTerminalsDir : ""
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
                      gitSnapshotSection: st.staticGitSnapshotSection ?? "",
                      landmarkSection: st.staticLandmarkSection ?? "",
                      pinnedContext: currentPinnedContext,
                      activeMemorySection,
                      terminalsDir: sessionTerminalsDir,
                      ...(mountedStores
                        ? {
                            sessionStoreDir: mountedStores.sessionStoreFilesDir,
                            personalStoreDir: mountedStores.personalStoreFilesDir
                          }
                        : {})
                    })
                const frozenSysPrompt =
                  !cfg.prefixFreeze && currentTimezone
                    ? `${baseSysPrompt}\n\nTimezone: ${currentTimezone}`
                    : baseSysPrompt
                st.frozenPrefixBaseline = {
                  providerId: active.providerID,
                  contextTier,
                  customSysPrompt: frozenSysPrompt
                }
                st.lastEmittedContextState = {
                  activeMemory: activeMemorySection,
                  pinnedContext: currentPinnedContext,
                  timezone: currentTimezone,
                  dynamicCatalog: currentDynamicCatalog
                }
                st.stickyContextDeltas.length = 0
                if (providerOrTierSwitched) {
                  st.lastPrefixFingerprint = null
                }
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
              } else if (!appliedSameModelCacheExactFork && isPsionic) {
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
                // Prune Code Mode / subagent / skill schemas that rely on omitted default docs or
                // concurrent GPU sessions, keeping all direct coding tools intact in sorted order.
                const hasShellInTools = Object.prototype.hasOwnProperty.call(event.tools, "shell")
                const filteredTools: typeof event.tools = {}
                for (const name of Object.keys(event.tools).sort()) {
                  if (name === "bash" && hasShellInTools) continue
                  if (usePatchTool && (name === "edit" || name === "write")) continue
                  if (!usePatchTool && name === "patch") continue
                  if (roleLower === "worker" && (name === "question" || name === "subagent")) continue
                  if (
                    name === ACK_NOTIFICATION_TOOL_NAME ||
                    name === GET_DYNAMIC_TOOLS_NAME ||
                    name === CALL_DYNAMIC_TOOL_NAME ||
                    name === SEARCH_CONVERSATIONS_TOOL_NAME ||
                    name === WORKSPACE_MAP_TOOL_NAME ||
                    name === PROGRAMMATIC_BATCH_TOOL_NAME ||
                    name === "execute" ||
                    name === "subagent" ||
                    name === "skill"
                  ) {
                    continue
                  }
                  if (active.contextTokens <= 16_384 && name.startsWith("memory_")) continue
                  if (
                    active.contextTokens <= 8_192 &&
                    (name === "question" || name === "webfetch" || name === "websearch")
                  ) {
                    continue
                  }
                  filteredTools[name] = event.tools[name]!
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
                // Canonicalize tool declaration ordering across steps/turns and keep Tier 1 static core
                // <= 5,000 tokens when dynamic tool partitioning is enabled (#14252, #14261).
                const sortedTools: typeof event.tools = {}
                for (const name of Object.keys(event.tools).sort()) {
                  if (name === "bash" && hasShellInTools) continue
                  if (usePatchTool && (name === "edit" || name === "write")) continue
                  if (!usePatchTool && name === "patch") continue
                  if (roleLower === "worker" && (name === "question" || name === "subagent")) continue
                  if (name === ACK_NOTIFICATION_TOOL_NAME && !includeAckTool) continue
                  if (cfg.dynamicTools) {
                    if (!TIER1_STATIC_CORE_TOOLS.has(name)) continue
                  } else if (name === GET_DYNAMIC_TOOLS_NAME || name === CALL_DYNAMIC_TOOL_NAME) {
                    continue
                  }
                  sortedTools[name] = event.tools[name]!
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

              if (cfg.obsMask) {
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
              if (!isPsionic && cfg.longReasoningThresholdTokens > 0) {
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

              // Two-threshold speculative background compaction (#14254):
              //   - [startRatio, persistRatio): non-blocking background snapshot; active prefix untouched.
              //   - >= persistRatio with ready valid snapshot: < 50ms atomic cutover preserving tail K+1..N.
              //   (Skip default auto-cutover on <=32K local Psionic where OpenCode already enforces a tight
              //    10% synchronous local buffer, unless explicit `options.speculativeCompaction` was passed.)
              const runSpeculativeHere =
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
                  console.warn(
                    `[oa-harness] post-compaction prompt overshoot on ${active.providerID} (${estimatedPromptTokens} est. tok > target ${postTarget} / ${active.contextTokens} ctx)`
                  )
                }
              }
              })
            }),
          providerHookFilter
        )

        // 6. Compaction hook: Compact-Bench (`2610.31710` SHIP) + MemTrace (`2610.04838`) + Working-Set Restore (`#14176`)
  })
