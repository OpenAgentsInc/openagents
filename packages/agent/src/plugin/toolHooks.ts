import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { PersistentAgentFileStore } from "../agentStores.ts"
import { AGENT_Q_PROVIDER_ID } from "../agentQProviderPlugin.ts"
import { resolveOpenAgentsProjectsRoot } from "../conversationSearch.ts"
import { PSIONIC_PROVIDER_ID } from "../psionicProviderPlugin.ts"
import {
  classifyToolCapabilityAndReversibility,
  computeQApproachSignature,
  createLiveSymbolicSessionRuntime,
  evaluateQAuthorityDelegateGate,
  evaluateQAuthorityReversibilityLandmarkGate,
  extractExternalDelegateCallSpec,
  Q_LEDGER_TOOL_NAME,
  syncSymbolicLedgerFromSession
} from "../q/liveSymbolicHarness.ts"
import { Plugin, Tool } from "@opencode/plugin/effect"
import { Effect } from "effect"
import {
  CALL_DYNAMIC_TOOL_NAME
} from "../dynamicTools.ts"
import {
  EXECUTE_BATCH_SPILL_BUDGET,
  EXECUTE_BATCH_TOOL_NAME
} from "../tools/executeBatch.ts"
import {
  isNonPdfProviderId,
  MAX_NATIVE_PDF_ATTACH_BYTES,
  READ_PDF_TOOL_NAME
} from "../tools/readPdf.ts"
import { formatPdfSummaryForAgent, inspectPdfFile } from "../pdfReader.ts"
import {
  buildWorkerWorktreeNotice,
  canonicalizeToolCallInput,
  captureShellMutationSnapshot,
  checkBroadOrTccScan,
  checkEditIntegrity,
  computeToolCallSig,
  computeTrackedRepoHash,
  computeToolPulseErrorSig,
  detectShellModifiedFiles,
  evaluateQuestionToolCall,
  evaluateToolCallLoopWindow,
  findDepSyncConsumerHint,
  formatDuplicateToolHardBlockMessage,
  isAllowedExtraPrefix,
  isPotentiallyMutatingShellCommand,
  isSpecialistAgentRole,
  isToolAllowedForSpecialistRole,
  isTruncatedStreamError,
  isWriteOrEditToolCall,
  LOOP_WINDOW_SIZE,
  resolveAgentCapabilityProfile,
  resolveToolSpillBudget,
  STREAM_TRUNCATION_RECOVERY_CUE,
  type ParentForkSnapshot,
  type ToolCallWindowEntry,
  type ToolSpillBudget,
  translateParentPathToWorktree
} from "../oaHarnessCore.ts"
import {
  resolveOpenAgentsSessionsRoot,
  resolveOpenCodeGlobalToolOutputDirs,
  resolveSessionMcpsDir,
  resolveSessionTerminalsDir,
  resolveSessionToolOutputsDir
} from "../sessionArtifacts.ts"
import {
  captureBareGitPreSnapshot,
  scrubPlantedBareGitEscape
} from "../sandbox/hostShellSandbox.ts"
import {
  mapToolNameToContainerProxy,
  translateContainerPathForHostMirror,
  unwrapContainerDisplayToolName
} from "../sandbox/containerToolRouter.ts"
import {
  buildDistilledFrontierRescueBrief,
  doesToolStepMatchUserGoal,
  evaluateTrajectorySupervisorStep
} from "../sidecars/olmicroLayer2Sidecars.ts"
import { extractBackgroundOutputPathFromText } from "../engine/engineHelpers.ts"
import { replaceOversizedToolResult, stampToolResultTruncatedMeta } from "./contextAndSpillHelpers.ts"
import {
  appendNoticeToToolResult,
  asRecord,
  extractPatchPaths,
  type HarnessPluginRuntime,
  type PendingSubagentSpawnSpec,
  readToolResultText,
  resolveToolPath,
  strField
} from "./pluginTypes.ts"

export const registerHarnessToolHooks = (
  rt: HarnessPluginRuntime,
  ctx: Plugin.Context
) =>
  Effect.gen(function* () {
  const {
    options,
    cfg,
    diag,
    prepareIsolatedWorkerWorktree,
    dynamicRegistry,
    activeDynamicDispatchDepth,
    fileLockManager,
    activeFileLockReleases,
    sessionWorktrees,
    forkChildSessions,
    explicitModelSubagentSessions,
    pendingSubagentSpawns,
    pendingSpawnByCallId,
    frozenSiblingSnapshotsByTurnKey,
    resolveSessionProviderAndContext,
    ensureInitialDirtyPaths,
    resolveSessionCwd,
    getSessionState,
    recordTrackedFile,
    resolveMountedStoresForSession,
    ensureMountedStoresInitialized,
    applyBoundChildSubagent,
    setRepeatBumpLevel
  } = rt

        // 2. Pre-tool hook: Direct-to-Dynamic Shim (#14252) + TCC / CWD Confinement Guard + Sliding-Window Loop Hard-Block + Step Cap (#14225)
        yield* ctx.tool.hook("execute.before", (event) => {
          const sid = String(event.sessionID)
          const st = getSessionState(event.sessionID)

          const dispatchDepth = activeDynamicDispatchDepth.get(sid) ?? 0
          const active = resolveSessionProviderAndContext(event.sessionID, st)
          const isPsionic = active.providerID === PSIONIC_PROVIDER_ID
          const isAgentQ = active.providerID === AGENT_Q_PROVIDER_ID
          const isLocalQwen = isPsionic || isAgentQ

          // Normalize `bash` calls onto OpenCode's canonical `shell` tool so models trained on
          // `bash` execute seamlessly while `event.tools` serializes only one shell schema (#14261).
          if (event.tool === "bash" && rt.getHasRegisteredShellTool()) {
            event.tool = "shell"
          }

          const activeAgentRole = String(event.agent ?? "build").trim().toLowerCase()

          // Block recursive context forks from already-forked child sessions (<fork_child_lineage/> guard, survives compaction) (#14266).
          if (event.tool === "subagent") {
            const preSubInp = asRecord(event.input)
            const preForkTurns =
              typeof preSubInp["forkTurns"] === "number" &&
              Number.isFinite(preSubInp["forkTurns"]) &&
              preSubInp["forkTurns"] > 0
                ? Math.max(1, Math.floor(preSubInp["forkTurns"]))
                : undefined
            const preForkRequested = preSubInp["fork"] === true || preForkTurns !== undefined
            if (preForkRequested && (forkChildSessions.has(sid) || st.isForkChild)) {
              diag.recursiveForkBlocks += 1
              return Effect.fail(
                new Tool.Error({
                  message:
                    "Refused: recursive context fork from an already-forked child subagent is prohibited (<fork_child_lineage/> guard)."
                })
              )
            }
          }

          // Enforce strict per-role tool allowlists on specialist agents (`explore`, `past_chat`, `verify`, `worker`, `coordinator`) (#14266).
          if (isSpecialistAgentRole(activeAgentRole)) {
            const roleCheck = isToolAllowedForSpecialistRole(activeAgentRole, event.tool)
            if (!roleCheck.allowed) {
              diag.subagentRoleViolations += 1
              return Effect.fail(
                new Tool.Error({
                  message: roleCheck.reason ?? `Tool "${event.tool}" is denied for agent "${activeAgentRole}".`
                })
              )
            }
            if (activeAgentRole === "past_chat" && (event.tool === "read" || event.tool === "grep")) {
              const inpRec = asRecord(event.input)
              const rawTarget = strField(inpRec, "path", "filePath", "file_path")
              const projectsRoot = resolveOpenAgentsProjectsRoot(options.projectsDir)
              const resolvedTarget = rawTarget
                ? path.isAbsolute(rawTarget)
                  ? path.resolve(rawTarget)
                  : path.resolve(projectsRoot, rawTarget)
                : projectsRoot
              if (!isAllowedExtraPrefix(resolvedTarget, [projectsRoot])) {
                diag.subagentRoleViolations += 1
                return Effect.fail(
                  new Tool.Error({
                    message: `Refused: past_chat agent may only read/grep sanitized .jsonl transcript mirrors under "${projectsRoot}" (attempted: "${resolvedTarget}").`
                  })
                )
              }
              event.input = { ...inpRec, path: resolvedTarget }
            }
          }

          // Intercept malformed, placeholder, tool-hunting, or subagent-originated `question` calls
          // before UI rendering (#14264).
          if (cfg.degenerateQuestionGuard && event.tool === "question") {
            return Effect.gen(function* () {
              const sInfo = yield* ctx.session
                .get({ sessionID: event.sessionID })
                .pipe(Effect.orElseSucceed(() => undefined))
              const sData = sInfo
                ? asRecord((sInfo as unknown as Record<string, unknown>)["data"] ?? sInfo)
                : null
              const isSubagentSession = Boolean(
                sData && typeof sData["parentID"] === "string" && sData["parentID"].trim().length > 0
              )
              const verdict = evaluateQuestionToolCall(event.input, {
                isSubagentSession,
                isAutonomousTurn:
                  st.isAutonomousWakeupTurn || Boolean(options.isAutonomousTurn?.(event.sessionID))
              })
              if (!verdict.allowed) {
                diag.degenerateQuestionBlocks += 1
                return yield* Effect.fail(
                  new Tool.Error({ message: verdict.errorMessage ?? "Invalid question call." })
                )
              }
            })
          }

          // Record explicit subagent model overrides, KV-cache-preserving `fork`/`forkTurns` snapshots,
          // recursive-fork guards, and isolated `worker` worktree roots before OpenCode creates the child session (#14263, #14266).
          if (event.tool === "subagent") {
            const subInp = asRecord(event.input)
            const targetAgentLower = String(subInp["agent"] ?? "").trim().toLowerCase()
            const explicitModel = typeof subInp["model"] === "string" ? subInp["model"].trim() : ""
            const inheritParent = subInp["inheritParentModel"] === true
            const rawForkTurns =
              typeof subInp["forkTurns"] === "number" && Number.isFinite(subInp["forkTurns"]) && subInp["forkTurns"] > 0
                ? Math.max(1, Math.floor(subInp["forkTurns"]))
                : undefined
            const forkRequested = subInp["fork"] === true || rawForkTurns !== undefined
            if (forkRequested && (forkChildSessions.has(sid) || st.isForkChild)) {
              diag.recursiveForkBlocks += 1
              return Effect.fail(
                new Tool.Error({
                  message:
                    "Refused: recursive context fork from an already-forked child subagent is prohibited (<fork_child_lineage/> guard)."
                })
              )
            }

            const rawWorktree = subInp["worktree"]
            const worktreeRequested =
              targetAgentLower === "worker" &&
              (rawWorktree === true ||
                (typeof rawWorktree === "string" && rawWorktree.trim().length > 0))
            let worktreeSpec: { readonly parentCwd: string; readonly worktreeCwd: string } | undefined
            let rewrittenPrompt = String(subInp["prompt"] ?? "")
            if (worktreeRequested) {
              worktreeSpec = prepareIsolatedWorkerWorktree(sid, resolveSessionCwd(sid), rawWorktree)
              diag.worktreeWorkerSpawns += 1
              rewrittenPrompt = `${buildWorkerWorktreeNotice(worktreeSpec)}\n\n${rewrittenPrompt}`
            }

            let parentForkSnapshot: ParentForkSnapshot | undefined
            if (forkRequested && st.lastSentParentForkSnapshot !== null) {
              const turnSnapKey = `${sid}::${String(event.messageID || st.contextTurnCount)}`
              let sharedSnap = frozenSiblingSnapshotsByTurnKey.get(turnSnapKey)
              if (!sharedSnap) {
                sharedSnap = st.lastSentParentForkSnapshot
                frozenSiblingSnapshotsByTurnKey.set(turnSnapKey, sharedSnap)
                if (frozenSiblingSnapshotsByTurnKey.size > 32) {
                  const oldest = frozenSiblingSnapshotsByTurnKey.keys().next().value
                  if (oldest !== undefined) frozenSiblingSnapshotsByTurnKey.delete(oldest)
                }
              }
              parentForkSnapshot = sharedSnap
              diag.forkSubagentSpawns += 1
            } else if (forkRequested) {
              diag.forkSubagentSpawns += 1
            }

            const {
              inheritParentModel: _omitInherit,
              fork: _omitFork,
              forkTurns: _omitForkTurns,
              worktree: _omitWorktree,
              ...restSubInp
            } = subInp
            event.input = {
              ...restSubInp,
              prompt: rewrittenPrompt
            }

            const existingChild = typeof subInp["sessionID"] === "string" ? subInp["sessionID"].trim() : ""
            const explicitModelOverride = explicitModel.length > 0 || inheritParent
            if (existingChild.length > 0) {
              if (explicitModelOverride) {
                explicitModelSubagentSessions.add(existingChild)
              }
            } else {
              const nowMs = Date.now()
              for (let i = pendingSubagentSpawns.length - 1; i >= 0; i--) {
                if (nowMs - pendingSubagentSpawns[i]!.createdAtMs > 60_000) {
                  const expired = pendingSubagentSpawns[i]!
                  pendingSpawnByCallId.delete(expired.callId)
                  pendingSubagentSpawns.splice(i, 1)
                }
              }
              const spec: PendingSubagentSpawnSpec = {
                callId: String(event.id),
                parentSessionID: sid,
                agent: targetAgentLower,
                title: String(subInp["description"] ?? "").trim(),
                childDirectivePrompt: rewrittenPrompt,
                explicitModelOverride,
                forkRequested,
                forkTurns: rawForkTurns,
                parentForkSnapshot,
                worktreeSpec,
                createdAtMs: nowMs
              }
              pendingSubagentSpawns.push(spec)
              pendingSpawnByCallId.set(spec.callId, spec)
            }
          }

          // Translate parent/relative file paths & shell workdirs for isolated worktree `worker` subagents (#14266).
          const activeWt = sessionWorktrees.get(sid)
          if (activeWt) {
            const inpRec = asRecord(event.input)
            if (
              event.tool === "read" ||
              event.tool === READ_PDF_TOOL_NAME ||
              event.tool === "edit" ||
              event.tool === "write"
            ) {
              const rawP = strField(inpRec, "path", "filePath", "file_path")
              if (rawP) {
                const translated = translateParentPathToWorktree(
                  rawP,
                  activeWt.parentCwd,
                  activeWt.worktreeCwd
                )
                event.input = { ...inpRec, path: translated }
              }
            } else if (event.tool === "glob" || event.tool === "grep") {
              const rawP = strField(inpRec, "path", "filePath", "file_path")
              const translated = rawP
                ? translateParentPathToWorktree(rawP, activeWt.parentCwd, activeWt.worktreeCwd)
                : activeWt.worktreeCwd
              event.input = { ...inpRec, path: translated }
            } else if (event.tool === "shell") {
              const rawWd = strField(inpRec, "workdir", "cwd")
              const translatedWd = rawWd
                ? translateParentPathToWorktree(rawWd, activeWt.parentCwd, activeWt.worktreeCwd)
                : activeWt.worktreeCwd
              event.input = { ...inpRec, workdir: translatedWd }
            }
          }

          // Transparent self-healing shim: if a model invokes an offloaded Tier 2 tool directly
          // instead of wrapping in `call_dynamic_tool`, rewrite into `call_dynamic_tool` seamlessly
          // (skipped on <= 32K compact local profiles and specialist roles whose allowed tools are exposed statically).
          const isCompactMicroLocal = isPsionic && active.contextTokens <= 32_768
          if (
            dispatchDepth === 0 &&
            !event.codemode &&
            !isCompactMicroLocal &&
            cfg.dynamicTools &&
            (!isSpecialistAgentRole(activeAgentRole) || activeAgentRole === "worker")
          ) {
            if (event.tool === CALL_DYNAMIC_TOOL_NAME) {
              // Outer wrapper: count assistant message step once; inner `toolCtx.tool.call` runs TCC + loop checks on the resolved target tool.
              const stepKey =
                typeof event.messageID === "string" && event.messageID.length > 0
                  ? `msg:${event.messageID}`
                  : `ctx:${st.contextTurnCount}`
              if (!st.seenTurnStepKeys.has(stepKey)) {
                st.seenTurnStepKeys.add(stepKey)
                st.turnStepCount += 1
              }
              return Effect.void
            }
            const directOffloaded = dynamicRegistry.resolveDirectOffloadedTool(event.tool)
            if (directOffloaded) {
              event.input = {
                namespace: directOffloaded.namespace,
                toolName: directOffloaded.toolName,
                arguments: event.input ?? {}
              }
              event.tool = CALL_DYNAMIC_TOOL_NAME
              const stepKey =
                typeof event.messageID === "string" && event.messageID.length > 0
                  ? `msg:${event.messageID}`
                  : `ctx:${st.contextTurnCount}`
              if (!st.seenTurnStepKeys.has(stepKey)) {
                st.seenTurnStepKeys.add(stepKey)
                st.turnStepCount += 1
              }
              return Effect.void
            }
          }

          const activeContainer = options.getSessionContainer?.(sid) ?? null
          const cwd = resolveSessionCwd(event.sessionID)
          const sessionsRoot = resolveOpenAgentsSessionsRoot(options.sessionsDir)
          const sessionToolOutputsDir = resolveSessionToolOutputsDir(event.sessionID, sessionsRoot)
          const sessionTerminalsDir = resolveSessionTerminalsDir(event.sessionID, sessionsRoot)
          const sessionMcpsDir = resolveSessionMcpsDir(event.sessionID, sessionsRoot)
          const projectsRoot = resolveOpenAgentsProjectsRoot(options.projectsDir)
          const stores = ensureMountedStoresInitialized(event.sessionID)
          const confineCwd = process.env["OA_AGENT_CONFINE_CWD"] === "1"
          if (!activeContainer && (cfg.tccGuard || confineCwd)) {
            const opencodeGlobalToolOutputDirs = resolveOpenCodeGlobalToolOutputDirs()
            const refusal = checkBroadOrTccScan(event.tool, event.input, cwd, os.homedir(), {
              confineCwd,
              allowedReadPrefixes: [
                sessionToolOutputsDir,
                sessionTerminalsDir,
                sessionMcpsDir,
                projectsRoot,
                ...opencodeGlobalToolOutputDirs,
                ...(activeWt ? [activeWt.worktreeCwd] : [])
              ],
              allowedWritePrefixes: [
                stores.sessionStoreFilesDir,
                stores.personalStoreFilesDir,
                ...(activeWt ? [activeWt.worktreeCwd] : [])
              ],
              readOnlyManagedPrefixes: [
                sessionsRoot,
                projectsRoot,
                stores.sessionStoreSyncDir,
                stores.personalStoreSyncDir,
                ...opencodeGlobalToolOutputDirs
              ]
            })
            if (refusal) {
              diag.tccBlocks += 1
              return Effect.fail(new Tool.Error({ message: refusal }))
            }
          }

          // Transparent PDF read fallback for non-PDF models (Psionic, Fireworks, SubQ)
          // and PDFs exceeding OpenCode's 20 MiB inline media cap (#14336).
          if (event.tool === "read") {
            const inpRec = asRecord(event.input)
            const rawReadPath = strField(inpRec, "path", "filePath", "file_path")
            if (rawReadPath && rawReadPath.toLowerCase().endsWith(".pdf")) {
              const absPdfPath = path.isAbsolute(rawReadPath)
                ? path.resolve(rawReadPath)
                : path.resolve(cwd, rawReadPath)
              let pdfSize = -1
              try {
                const stFile = fs.statSync(absPdfPath)
                if (stFile.isFile()) pdfSize = stFile.size
              } catch {
                pdfSize = -1
              }
              if (
                pdfSize >= 0 &&
                (isNonPdfProviderId(active.providerID) || pdfSize > MAX_NATIVE_PDF_ATTACH_BYTES)
              ) {
                event.tool = READ_PDF_TOOL_NAME
                event.input = {
                  path: absPdfPath,
                  mode: "text",
                  ...(isLocalQwen ? { maxChars: 12_000 } : {})
                }
              }
            }
          }

          // Pre-flight 100 MiB SQLite quota check for direct `write`/`edit` calls targeting mounted stores (#14256).
          if (event.tool === "write" || event.tool === "edit") {
            const inpRec = asRecord(event.input)
            const rawTarget = strField(inpRec, "path", "filePath", "file_path")
            if (rawTarget) {
              const absTarget = path.isAbsolute(rawTarget) ? path.resolve(rawTarget) : path.resolve(cwd, rawTarget)
              const matchedStoreRoot = isAllowedExtraPrefix(absTarget, [stores.sessionStoreFilesDir])
                ? stores.sessionStoreRoot
                : isAllowedExtraPrefix(absTarget, [stores.personalStoreFilesDir])
                  ? stores.personalStoreRoot
                  : null
              if (matchedStoreRoot) {
                const store = new PersistentAgentFileStore({
                  storeRoot: matchedStoreRoot,
                  quotaBytes: options.storeQuotaBytes
                })
                try {
                  const rel = path.relative(store.filesDir, absTarget).replace(/\\/g, "/")
                  let projectedBytes = 0
                  if (event.tool === "write") {
                    const content = typeof inpRec["content"] === "string" ? inpRec["content"] : ""
                    projectedBytes = Buffer.byteLength(content, "utf8")
                  } else {
                    const oldStr = strField(inpRec, "oldString", "old_string")
                    const newStr = strField(inpRec, "newString", "new_string")
                    const curBytes = fs.existsSync(absTarget) ? fs.statSync(absTarget).size : 0
                    projectedBytes = Math.max(
                      0,
                      curBytes - Buffer.byteLength(oldStr, "utf8") + Buffer.byteLength(newStr, "utf8")
                    )
                  }
                  const q = store.checkQuotaForWrite(rel, projectedBytes)
                  if (!q.allowed) {
                    diag.storeQuotaRejections += 1
                    return Effect.fail(
                      new Tool.Error({
                        message: `Refused: store write to '${rel}' (${projectedBytes.toLocaleString("en-US")} bytes) exceeds store quota (${q.quotaBytes.toLocaleString("en-US")} bytes; projected=${q.projectedBytes.toLocaleString("en-US")}).`
                      })
                    )
                  }
                } finally {
                  store.close()
                }
              }
            }
          }

          // Count per-turn steps by distinct assistant LLM message (`event.messageID`) rather than
          // individual parallel tool calls so parallel read/search batches are never penalized.
          const stepKey =
            typeof event.messageID === "string" && event.messageID.length > 0
              ? `msg:${event.messageID}`
              : `ctx:${st.contextTurnCount}`
          if (!st.seenTurnStepKeys.has(stepKey)) {
            st.seenTurnStepKeys.add(stepKey)
            st.turnStepCount += 1
          }
          const maxSteps = cfg.maxTurnSteps
          if (!st.isGoalModeTurn && maxSteps > 0 && st.turnStepCount > maxSteps) {
            return Effect.fail(
              new Tool.Error({
                message: `Per-turn step cap reached (${maxSteps} steps executed in this turn). Summarize your progress and reply concisely to the user, or ask to continue.`
              })
            )
          }

          // Agent Q Phase Q6.3 (#14378): Live Predict-Before-Verify extraction, Counterexample
          // Dead-End blocking, Minimum-Cost Distinguishing-Probe rule, and `#authority`
          // Reversibility Lattice + Dynamic Session Taint Narrowing.
          if (isAgentQ) {
            if (st.qSymbolic === null) {
              st.qSymbolic = createLiveSymbolicSessionRuntime({
                sessionsRoot,
                sessionID: sid,
                cwd: st.cwd,
                initialPromptText: st.originalUserGoal || st.latestUserTurnText,
                userSecurityConstraints: st.userSecurityConstraints
              })
            }
            const qSym = st.qSymbolic

            // Extract & strip optional inline prediction metadata on `shell`/`bash`, or bind staged `q_ledger` prediction.
            if (event.tool === "shell" || event.tool === "bash") {
              const rawShellInp = asRecord(event.input)
              const hasInlinePrediction =
                typeof rawShellInp["expectedExit"] === "number" ||
                typeof rawShellInp["expectedSignalSubstring"] === "string" ||
                typeof rawShellInp["testsHypothesisId"] === "string"
              if (hasInlinePrediction) {
                const {
                  expectedExit: rawExpExit,
                  expectedSignalSubstring: rawExpSignal,
                  testsHypothesisId: rawHypId,
                  ...cleanShellInp
                } = rawShellInp
                event.input = cleanShellInp
                const approachSig = computeQApproachSignature("shell", cleanShellInp)
                qSym.pendingPredictionsByCallId.set(String(event.id), {
                  expectedExit: typeof rawExpExit === "number" ? Math.trunc(rawExpExit) : 0,
                  ...(typeof rawExpSignal === "string" && rawExpSignal.length > 0
                    ? { expectedSignalSubstring: rawExpSignal }
                    : {}),
                  testsHypothesisId:
                    typeof rawHypId === "string" && rawHypId.trim().length > 0
                      ? rawHypId.trim()
                      : "default",
                  approachSignature: approachSig
                })
              } else if (qSym.stagedPrediction !== null) {
                const cmdText = String(rawShellInp["command"] ?? "")
                const staged = qSym.stagedPrediction
                if (!staged.commandOrSignature || cmdText.includes(staged.commandOrSignature)) {
                  qSym.stagedPrediction = null
                  const approachSig = computeQApproachSignature("shell", rawShellInp)
                  qSym.pendingPredictionsByCallId.set(String(event.id), {
                    expectedExit: staged.expectedExit,
                    ...(staged.expectedSignalSubstring
                      ? { expectedSignalSubstring: staged.expectedSignalSubstring }
                      : {}),
                    testsHypothesisId: staged.testsHypothesisId,
                    approachSignature: approachSig
                  })
                }
              }
            }

            const qCls = classifyToolCapabilityAndReversibility(event.tool, event.input)
            if (qCls.taintSource !== null) {
              qSym.sessionTainted = true
              if (!qSym.taintSources.includes(qCls.taintSource)) {
                qSym.taintSources.push(qCls.taintSource)
              }
            }

            if (event.tool !== Q_LEDGER_TOOL_NAME) {
              const approachSig = computeQApproachSignature(event.tool, event.input)
              const adm = qSym.hypothesisTracker.checkActionAdmissible({
                approachSignature: approachSig,
                isProductionSourceMutation: qCls.isProductionSourceMutation,
                ranDistinguishingProbe: qSym.ranDistinguishingProbeSinceHypotheses
              })
              if (!adm.allowed) {
                if (adm.reason?.startsWith("falsified_dead_end_blocked")) {
                  diag.qCounterexampleBlocks += 1
                  return Effect.fail(
                    new Tool.Error({
                      message: `[Q Counterexample Block] Refused blind retry of falsified approach (${adm.reason}). Formulate a distinct approach or hypothesis before retrying.`
                    })
                  )
                }
                if (adm.reason?.startsWith("distinguishing_probe_required")) {
                  diag.qDistinguishingProbeBlocks += 1
                  return Effect.fail(
                    new Tool.Error({
                      message: `[Q Distinguishing-Probe Guard] Refused premature production edit (${adm.reason}). Run a read-only distinguishing probe (read, grep, or read-only shell check) first.`
                    })
                  )
                }
              }

              const lmCounts = qSym.landmarkGuard.getLandmarkCounts()
              const extDelSpec = extractExternalDelegateCallSpec(event.tool, event.input)
              const authGate =
                extDelSpec && !extDelSpec.isStatusOnly
                  ? evaluateQAuthorityDelegateGate({
                      delegateConnected: true,
                      mode: extDelSpec.mode,
                      configuredDecision: "allow",
                      tainted: qSym.sessionTainted,
                      secretScrubbed: true,
                      insideWorkspace: true
                    })
                  : evaluateQAuthorityReversibilityLandmarkGate({
                      reversibilityTier: qCls.reversibilityTier,
                      hasReversiblePass: lmCounts.hasReversiblePass,
                      unlockedSubgoals: lmCounts.unlockedSubgoals,
                      regressedSubgoals: qSym.regressedSubgoalsCount,
                      configuredDecision: "allow",
                      capability: qCls.capability,
                      tainted: qSym.sessionTainted,
                      insideWorkspace: true
                    })
              if (authGate.decision === "deny") {
                return Effect.fail(
                  new Tool.Error({
                    message: `[Q Authority Reversibility/Landmark Gate: DENY] ${authGate.reason}. Pass reversible verification and lock all subgoal landmarks before executing irreversible effects.`
                  })
                )
              }
              if (authGate.decision === "ask") {
                if (qSym.oneShotTaintApprovals.has(approachSig)) {
                  qSym.oneShotTaintApprovals.delete(approachSig)
                } else if (qSym.oneShotTaintApprovals.has("*")) {
                  qSym.oneShotTaintApprovals.delete("*")
                } else {
                  diag.qTaintNarrowingAsks += 1
                  const askReason =
                    authGate.reason === "in_place_delegate_requires_explicit_approval"
                      ? `[Q Authority Delegate Gate: ASK] Direct 'in_place' external delegation bypasses isolated git worktree quarantine and requires explicit interactive approval for (${approachSig}). Prefer mode='worktree_patch' or approve once.`
                      : `[Q Authority Taint Narrowing: ASK] Session is tainted (${qSym.taintSources.join(", ") || "untrusted_external_input"}); 'Always Allow' on '${qCls.capability}' capability narrowed to explicit interactive approval for (${approachSig}).`
                  return Effect.fail(
                    new Tool.Error({
                      message: askReason
                    })
                  )
                }
              }

              if (qCls.isReadOnlyProbe && qSym.hypothesisTracker.getActiveHypothesisCount() >= 2) {
                qSym.ranDistinguishingProbeSinceHypotheses = true
              }
            }
          }

          if (cfg.toolPulse) {
            const csig = computeToolCallSig(event.tool, event.input)
            const canonical = canonicalizeToolCallInput(event.tool, event.input)
            const callSummary = `${event.tool}(${canonical.slice(0, 72)})`
            const entry: ToolCallWindowEntry = {
              sig: csig,
              tool: event.tool,
              summary: callSummary,
              editEpoch: st.editEpoch
            }
            const evalRes = evaluateToolCallLoopWindow(st.recentToolWindow, entry)
            st.recentToolWindow.push(entry)
            if (st.recentToolWindow.length > LOOP_WINDOW_SIZE) {
              st.recentToolWindow.shift()
            }

            if (evalRes.action === "hard_block") {
              setRepeatBumpLevel(event.sessionID, st, 2)
              diag.loopHardBlocks += 1
              diag.toolPulseCues += 1
              const priorSnippet = st.lastToolOutputBySig.get(`${st.editEpoch}:${csig}`)
              return Effect.fail(new Tool.Error({ message: formatDuplicateToolHardBlockMessage(priorSnippet) }))
            }

            if (evalRes.action === "warn") {
              const nextLevel: 1 | 2 = st.samplingRepeatBumpLevel >= 2 ? 2 : 1
              setRepeatBumpLevel(event.sessionID, st, nextLevel)
              st.pendingLoopWarnByCallId.set(
                String(event.id),
                evalRes.isPeriodicCycle
                  ? "[ToolPulse: Calling Repetition — periodic duplicate inspection cycle detected since last edit. Next repeat will be blocked; edit code now, change strategy, or reply to the user.]"
                  : "[ToolPulse: Calling Repetition — duplicate tool call detected since last edit. Next identical call will be blocked; edit code now, change strategy, or reply to the user.]"
              )
            } else if (st.samplingRepeatBumpLevel > 0) {
              // A genuinely distinct tool call succeeded after a repeat bump: step down cleanly.
              setRepeatBumpLevel(event.sessionID, st, 0)
            }
          }

          // Snapshot workspace state before potentially mutating shell commands (#14227)
          // and track in-flight shell calls + `#29316` bare-git pre-snapshots (#14270).
          if (event.tool === "shell" || event.tool === "bash") {
            const shellCmd = strField(asRecord(event.input), "command")
            rt.inFlightShellCalls.push({
              callId: String(event.id),
              sessionID: sid,
              command: shellCmd,
              cwd: st.cwd,
              createdAtMs: Date.now()
            })
            rt.pendingBareGitSnapshots.set(String(event.id), captureBareGitPreSnapshot(st.cwd))
            if (shellCmd && isPotentiallyMutatingShellCommand(shellCmd)) {
              ensureInitialDirtyPaths(st)
              st.pendingShellSnapshots.set(
                String(event.id),
                captureShellMutationSnapshot({
                  cwd: st.cwd,
                  command: shellCmd,
                  trackedRelPaths: [...st.trackedFiles.keys()]
                })
              )
            }
          }

          // Serialize concurrent file mutations per canonical path via FIFO FileOperationLockManager
          if (
            cfg.fileOperationLocks &&
            (event.tool === "write" || event.tool === "edit" || event.tool === "patch")
          ) {
            const inpRec = asRecord(event.input)
            const rawTargets =
              event.tool === "patch"
                ? extractPatchPaths(strField(inpRec, "patchText", "patch"))
                : [strField(inpRec, "path", "filePath", "file_path")].filter(Boolean)
            const canonicalTargets = Array.from(
              new Set(
                rawTargets.map((raw) =>
                  path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(st.cwd, raw)
                )
              )
            ).sort()
            if (canonicalTargets.length > 0) {
              return Effect.promise(async () => {
                const releases: Array<() => void> = []
                const prevWaits = fileLockManager.contentionWaits
                try {
                  for (const target of canonicalTargets) {
                    releases.push(await fileLockManager.acquireFileLock(target))
                  }
                  const deltaWaits = fileLockManager.contentionWaits - prevWaits
                  if (deltaWaits > 0) {
                    diag.fileLockContentionWaits += deltaWaits
                  }
                  activeFileLockReleases.set(String(event.id), releases)
                } catch (err) {
                  for (const rel of releases) rel()
                  throw err
                }
              })
            }
          }

          if (activeContainer) {
            const proxiedTool = mapToolNameToContainerProxy(event.tool)
            if (proxiedTool) {
              event.tool = proxiedTool
            }
          }

          return Effect.void
        })

        // 3. Post-tool hook: Edit-Ground, DepSync, ToolPulse, PMCoder, FaithCheck receipts, MemTrace, Spill guard
        yield* ctx.tool.hook("execute.after", (event) =>
          Effect.flatMap(
            Effect.sync((): string | null => {
            const lockReleases = activeFileLockReleases.get(String(event.id))
            if (lockReleases) {
              activeFileLockReleases.delete(String(event.id))
              for (const rel of lockReleases) {
                try {
                  rel()
                } catch {
                  // ignore lock release errors
                }
              }
            }
            const st = getSessionState(event.sessionID)
            const activeContainerAfter = options.getSessionContainer?.(String(event.sessionID)) ?? null
            const toolName = unwrapContainerDisplayToolName(event.tool)
            const inp = asRecord(event.input)
            const isCompleted = event.status === "completed"
            const meta = isCompleted ? asRecord(event.result.metadata) : {}
            const pendingSpawnSpec = pendingSpawnByCallId.get(String(event.id))
            if (pendingSpawnSpec) {
              pendingSpawnByCallId.delete(String(event.id))
              const qIdx = pendingSubagentSpawns.indexOf(pendingSpawnSpec)
              if (qIdx >= 0) pendingSubagentSpawns.splice(qIdx, 1)
              if (isCompleted) {
                const spawnedChildId = typeof meta["sessionID"] === "string" ? meta["sessionID"].trim() : ""
                if (spawnedChildId.length > 0) {
                  applyBoundChildSubagent(spawnedChildId, pendingSpawnSpec)
                }
              }
            }
            const exitCode =
              typeof meta["exit"] === "number"
                ? meta["exit"]
                : typeof meta["exitCode"] === "number"
                  ? meta["exitCode"]
                  : 0
            const isErr = !isCompleted || exitCode !== 0
            const cues: Array<string> = []
            const active = resolveSessionProviderAndContext(event.sessionID, st)
            const isPsionic = active.providerID === PSIONIC_PROVIDER_ID
            const isAgentQ = active.providerID === AGENT_Q_PROVIDER_ID

            // Bound oversized tool outputs while preserving deep error tails and coordinating
            // `metadata.truncated` with `@opencode/ToolOutput` so `<sessionsRoot>/<sessionId>/tool-outputs/`
            // is the single authoritative spill directory (#14262):
            // - Cloud `read`: exempt from disk spilling (`Infinity` opt-out; prevents recursive spill loops).
            // - Local `psionic` (`<= 32K`) `read`: bound inline with an `offset`/`limit` continuation hint
            //   on the original workspace file and ZERO secondary spill files in `tool-outputs/`.
            // - All non-`read` tools: spill above `thresholdChars` (`40K` Cloud) OR `thresholdLines` (`1,800` Cloud).
            if (isCompleted) {
              if (!isPsionic && toolName === "read") {
                const existingTruncated = Boolean(asRecord(event.result.metadata)["truncated"])
                event.result = stampToolResultTruncatedMeta(event.result, existingTruncated)
              } else if (isPsionic && toolName === "read") {
                const spillBudget = resolveToolSpillBudget(active.providerID, active.contextTokens, false)
                const rawFilePath = strField(inp, "path", "filePath", "file_path") || "<file>"
                const reqOffset =
                  typeof inp["offset"] === "number" && Number.isFinite(inp["offset"])
                    ? Math.max(1, Math.floor(inp["offset"]))
                    : 1
                const nextOffset = reqOffset + Math.max(40, Math.floor(spillBudget.targetLines * 0.4))
                const readNotice = `[Psionic Read Window: Call read({ path: ${JSON.stringify(rawFilePath)}, offset: ${nextOffset}, limit: 120 }) for next lines.]`
                const adjustedBudget: ToolSpillBudget = {
                  ...spillBudget,
                  targetChars: Math.max(400, spillBudget.targetChars - readNotice.length - 128)
                }
                const bounded = replaceOversizedToolResult(event.result, adjustedBudget, undefined)
                if (bounded.truncated) {
                  event.result = appendNoticeToToolResult(bounded.result, readNotice)
                } else {
                  const existingTruncated = Boolean(asRecord(event.result.metadata)["truncated"])
                  event.result = stampToolResultTruncatedMeta(event.result, existingTruncated)
                }
              } else {
                const isBatchOutput =
                  !isPsionic && (toolName === EXECUTE_BATCH_TOOL_NAME || toolName === "execute")
                const spillBudget = isBatchOutput
                  ? EXECUTE_BATCH_SPILL_BUDGET
                  : resolveToolSpillBudget(
                      active.providerID,
                      active.contextTokens,
                      cfg.diskToolSpill
                    )
                const sessionsRoot = resolveOpenAgentsSessionsRoot(options.sessionsDir)
                const replaced = replaceOversizedToolResult(
                  event.result,
                  spillBudget,
                  cfg.diskToolSpill
                    ? {
                        sessionId: event.sessionID,
                        callId: String(event.id),
                        toolName,
                        sessionsRoot,
                        maxQuotaBytes: options.toolOutputQuotaBytes,
                        diagnostics: diag
                      }
                    : undefined
                )
                if (replaced.truncated) {
                  event.result = replaced.result
                } else {
                  const existingTruncated = Boolean(asRecord(event.result.metadata)["truncated"])
                  event.result = stampToolResultTruncatedMeta(event.result, existingTruncated)
                }
              }
            }

            // Cache concise observed output per (editEpoch, callSig) so any subsequent duplicate
            // hard-block can remind the model inline what this exact call already returned.
            if (isCompleted && !isErr && cfg.toolPulse) {
              const obsText = readToolResultText(event.result).trim()
              if (obsText.length > 0) {
                const sigKey = `${st.editEpoch}:${computeToolCallSig(toolName, event.input)}`
                st.lastToolOutputBySig.set(sigKey, obsText.slice(0, 420))
                if (st.lastToolOutputBySig.size > 48) {
                  const oldestKey = st.lastToolOutputBySig.keys().next().value
                  if (oldestKey !== undefined) st.lastToolOutputBySig.delete(oldestKey)
                }
              }
            }

            // Read tracking
            if ((toolName === "read" || toolName === READ_PDF_TOOL_NAME) && !isErr) {
              const p = translateContainerPathForHostMirror(
                strField(inp, "path", "filePath", "file_path"),
                activeContainerAfter
              )
              if (p) recordTrackedFile(st, p, false)
            }

            // Edit / Write / Patch handling
            if (toolName === "edit" || toolName === "write" || toolName === "patch") {
              const targetPaths = (
                toolName === "patch"
                  ? extractPatchPaths(strField(inp, "patchText", "patch"))
                  : [strField(inp, "path", "filePath", "file_path")].filter(Boolean)
              ).map((p) => translateContainerPathForHostMirror(p, activeContainerAfter))

              if (!isErr) {
                const stores = resolveMountedStoresForSession(event.sessionID)
                for (const rawPath of targetPaths) {
                  const { absPath } = resolveToolPath(st.cwd, rawPath)
                  // Reconcile mounted session/personal store writes into `.sync/index.sqlite` (#14256).
                  const matchedStoreRoot = isAllowedExtraPrefix(absPath, [stores.sessionStoreFilesDir])
                    ? stores.sessionStoreRoot
                    : isAllowedExtraPrefix(absPath, [stores.personalStoreFilesDir])
                      ? stores.personalStoreRoot
                      : null
                  if (matchedStoreRoot) {
                    const store = new PersistentAgentFileStore({
                      storeRoot: matchedStoreRoot,
                      quotaBytes: options.storeQuotaBytes
                    })
                    try {
                      const syncRes = store.reconcileDiskMutation(absPath)
                      if (!syncRes.ok && syncRes.reason === "quota_exceeded") {
                        diag.storeQuotaRejections += 1
                        cues.push(`[Store Quota] ${syncRes.message}`)
                      } else if (syncRes.ok && syncRes.syncBlockedSecret) {
                        cues.push(
                          `[Store Security Gate] Detected ${syncRes.syncBlockedSecret} in '${syncRes.relPath}' — kept local-only and blocked from off-device cloud sync.`
                        )
                      }
                    } finally {
                      store.close()
                    }
                  }
                  // ToolPulse Blind-Edit detection (editing an existing file not previously viewed)
                  if (cfg.toolPulse && toolName === "edit" && !st.viewedAbsPaths.has(absPath)) {
                    diag.toolPulseCues += 1
                    cues.push(
                      `[ToolPulse: Blind Edit — you edited ${rawPath} without reading it first in this session. Verify surrounding context and coupled invariants.]`
                    )
                  }

                  recordTrackedFile(st, rawPath, true)

                  // Edit-Ground (`2608.06811 III-E`): zero-LLM-cost JSON & Python AST syntax check
                  if (cfg.editGround) {
                    const syntaxWarn = checkEditIntegrity(st.cwd, rawPath)
                    if (syntaxWarn) {
                      diag.editGroundWarnings += 1
                      cues.push(syntaxWarn)
                    }
                  }

                  // DepSync (`2611.29242`): untouched sibling consumer impact hint
                  if (cfg.depSync) {
                    const oldStr = strField(inp, "oldString", "old_string")
                    const newStr = strField(inp, "newString", "new_string", "content", "patchText")
                    const depHint = findDepSyncConsumerHint({
                      cwd: st.cwd,
                      rawPath,
                      oldString: oldStr,
                      newString: newStr,
                      editedAbsPaths: st.editedAbsPaths
                    })
                    if (depHint) {
                      diag.depSyncHints += 1
                      cues.push(depHint)
                    }
                  }

                  // PMCoder same-file churn tracker
                  if (cfg.pmCoder) {
                    if (st.lastEditedPath === absPath) st.sameFileChurn += 1
                    else {
                      st.lastEditedPath = absPath
                      st.sameFileChurn = 1
                    }
                  }

                  // FaithCheck receipt update (edit invalidates any previous test pass!)
                  const prevFailedBase = st.receipts.failedEditPath ? path.basename(st.receipts.failedEditPath) : ""
                  st.receipts = {
                    ...st.receipts,
                    hasEdited: true,
                    editedAfterTest: true,
                    failedEditPath:
                      prevFailedBase && prevFailedBase === path.basename(rawPath) ? "" : st.receipts.failedEditPath
                  }
                }

                // State-changing edit resets ToolPulse Failure Inertia (Eq. 9)
                if (cfg.toolPulse) {
                  st.lastErrorSig = ""
                  st.errorInertiaCount = 0
                }
              } else if (targetPaths.length > 0) {
                st.receipts = {
                  ...st.receipts,
                  failedEditPath: targetPaths[0]!
                }
              }
            }

            // Shell / Bash receipt, shell-mutation tracking (#14227), bare-git escape scrub & watchdog (#14270) & MemTrace command tracking
            let shellEditedFiles: Array<string> = []
            if (toolName === "shell" || toolName === "bash") {
              const inFlightIdx = rt.inFlightShellCalls.findIndex(
                (entry) => entry.callId === String(event.id)
              )
              if (inFlightIdx >= 0) {
                rt.inFlightShellCalls.splice(inFlightIdx, 1)
              }
              const bareSnap = rt.pendingBareGitSnapshots.get(String(event.id))
              rt.pendingBareGitSnapshots.delete(String(event.id))
              if (bareSnap) {
                const scrubRes = scrubPlantedBareGitEscape(bareSnap)
                if (scrubRes.scrubbed) {
                  diag.bareGitEscapesScrubbed += 1
                  cues.push(
                    `[Security: Bare-Git Escape Guard (#29316)] Scrubbed planted git execution trap (${scrubRes.details.join(", ")}).`
                  )
                }
              }
              if (isCompleted) {
                const outFileMeta = strField(meta, "file", "outputPath")
                const obsTxt = readToolResultText(event.result)
                const watchedOutFile = outFileMeta || extractBackgroundOutputPathFromText(obsTxt)
                const watchedPid =
                  typeof meta["pid"] === "number" && Number.isFinite(meta["pid"])
                    ? meta["pid"]
                    : null
                if (watchedOutFile) {
                  rt.shellOutputWatchdog.registerOutputFile(watchedOutFile, watchedPid)
                }
              }
              const cmd = strField(inp, "command")
              const shellSnap = st.pendingShellSnapshots.get(String(event.id))
              st.pendingShellSnapshots.delete(String(event.id))
              if (!isErr && shellSnap && cmd) {
                const initialDirty = ensureInitialDirtyPaths(st)
                shellEditedFiles = detectShellModifiedFiles({
                  cwd: st.cwd,
                  command: cmd,
                  before: shellSnap,
                  initialDirtyPaths: initialDirty
                })
                for (const rel of shellEditedFiles) {
                  recordTrackedFile(st, rel, true)
                }
                if (shellEditedFiles.length > 0 && cfg.toolPulse) {
                  st.lastErrorSig = ""
                  st.errorInertiaCount = 0
                }
              }

              const repoHash = computeTrackedRepoHash([...st.trackedFiles.values()])
              if (cmd) {
                st.trackedCmds.push({
                  command: cmd.slice(0, 200),
                  exitOk: !isErr,
                  editEpoch: st.editEpoch,
                  repoHash
                })
                if (st.trackedCmds.length > 24) st.trackedCmds.shift()
              }

              const lowCmd = cmd.toLowerCase()
              const isGit = /(?:^|[;&|]\s*)git\s/.test(lowCmd)
              const hasCommit = isGit && /\bcommit\b/.test(lowCmd)
              const hasPush = isGit && /\bpush\b/.test(lowCmd)
              if (shellEditedFiles.length > 0) {
                st.receipts = {
                  ...st.receipts,
                  hasEdited: true,
                  editedAfterTest: true,
                  ...(hasCommit ? { gitCommitted: !isErr || st.receipts.gitCommitted, gitCommitFailed: isErr } : {}),
                  ...(hasPush ? { gitPushed: !isErr || st.receipts.gitPushed, gitPushFailed: isErr } : {})
                }
              } else {
                st.receipts = {
                  ...st.receipts,
                  ranTest: true,
                  lastTestOk: !isErr,
                  editedAfterTest: false,
                  ...(hasCommit ? { gitCommitted: !isErr || st.receipts.gitCommitted, gitCommitFailed: isErr } : {}),
                  ...(hasPush ? { gitPushed: !isErr || st.receipts.gitPushed, gitPushFailed: isErr } : {})
                }
              }

              if (cfg.pmCoder) {
                if (isErr) st.failStreak += 1
                else st.failStreak = 0
              }
            }

            // Agent Q Phase Q6.3 (#14378): Post-tool Prediction Calibration, Counterexample Falsification,
            // Monotonic Landmark Lock/Regression, and Overlapping-Edit Landmark Re-Verification.
            if (isAgentQ && st.qSymbolic !== null) {
              const qSym = st.qSymbolic
              const sessionsRootForQ = resolveOpenAgentsSessionsRoot(options.sessionsDir)
              const callIdStr = String(event.id)
              const pendingPred = qSym.pendingPredictionsByCallId.get(callIdStr)
              if (pendingPred) {
                qSym.pendingPredictionsByCallId.delete(callIdStr)
                const obsOutput = isCompleted ? readToolResultText(event.result) : event.error.message
                const actualExit = isCompleted ? exitCode : exitCode !== 0 ? exitCode : 1
                const predRes = qSym.hypothesisTracker.recordPredictionOutcome(
                  {
                    testsHypothesisId: pendingPred.testsHypothesisId ?? "default",
                    approachSignature: pendingPred.approachSignature,
                    expectedExit: pendingPred.expectedExit,
                    ...(pendingPred.expectedSignalSubstring
                      ? { expectedSignalSubstring: pendingPred.expectedSignalSubstring }
                      : {})
                  },
                  {
                    actualExit,
                    output: obsOutput,
                    seq: st.seq
                  }
                )
                const counts = qSym.hypothesisTracker.getPredictionCounts()
                const calPct = qSym.hypothesisTracker.getPredictionCalibrationPct()
                diag.qPredictionChecksTotal = counts.total
                diag.qPredictionChecksMatched = counts.matched
                diag.qPredictionCalibrationPct = calPct

                if (predRes.matched) {
                  cues.push(
                    `[Q Prediction Verified — calibration=${calPct}% (${counts.matched}/${counts.total})]`
                  )
                } else {
                  qSym.pendingEpochBoundaryReason = "hypothesis_falsified"
                  cues.push(
                    `[Q Prediction Falsified — calibration=${calPct}% (${counts.matched}/${counts.total}); counterexample recorded in falsifiedDeadEnds for ${pendingPred.approachSignature}]`
                  )
                  if (counts.total >= 2 && calPct < 50) {
                    cues.push(
                      `[Q Controller Calibration Alert — prediction calibration dropped to ${calPct}% (${counts.matched}/${counts.total}). Stop guessing and run a minimum-cost distinguishing probe.]`
                    )
                  }
                }
                syncSymbolicLedgerFromSession({
                  runtime: qSym,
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
              }

              if (toolName === "shell" || toolName === "bash") {
                const cmdText = strField(inp, "command").trim()
                if (cmdText && shellEditedFiles.length === 0) {
                  const subgoalsBefore = qSym.landmarkGuard.exportSubgoals()
                  const matchedSg = subgoalsBefore.find(
                    (sg) =>
                      sg.verifyCommand.length > 0 &&
                      (cmdText === sg.verifyCommand || cmdText.includes(sg.verifyCommand))
                  )
                  const prevLocked = subgoalsBefore.filter((s) => s.status === "verified_locked").length
                  const stepCheckRes = qSym.landmarkGuard.recordStepCheck(
                    matchedSg?.id ?? null,
                    isCompleted ? exitCode : 1,
                    st.seq
                  )
                  if (stepCheckRes.lockedCount > prevLocked && matchedSg) {
                    qSym.pendingEpochBoundaryReason = "subgoal_locked"
                    if (qSym.regressedSubgoalsCount > 0) {
                      qSym.regressedSubgoalsCount = Math.max(0, qSym.regressedSubgoalsCount - 1)
                    }
                    cues.push(`[Q Subgoal Locked: ${matchedSg.title} (\`${matchedSg.verifyCommand}\` exit=0)]`)
                    syncSymbolicLedgerFromSession({
                      runtime: qSym,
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
                  } else if (stepCheckRes.regressedLockedSubgoal && matchedSg) {
                    diag.qLandmarkRegressions += 1
                    qSym.regressedSubgoalsCount += 1
                    cues.push(
                      `[Q Landmark Regression: locked subgoal '${matchedSg.title}' failed re-verification (\`${matchedSg.verifyCommand}\` exit=${exitCode}). Fix regression before proceeding.]`
                    )
                  }
                }
              }

              if ((toolName === "edit" || toolName === "write" || toolName === "patch") && !isErr) {
                const editedTargets =
                  toolName === "patch"
                    ? extractPatchPaths(strField(inp, "patchText", "patch"))
                    : [strField(inp, "path", "filePath", "file_path")].filter(Boolean)
                const lockedSubgoals = qSym.landmarkGuard
                  .exportSubgoals()
                  .filter((sg) => sg.status === "verified_locked")
                for (const sg of lockedSubgoals) {
                  const affected = qSym.subgoalAffectedPaths.get(sg.id) ?? []
                  const overlaps = editedTargets.some((t) =>
                    affected.some(
                      (ap) =>
                        t === ap ||
                        t.endsWith(`/${ap}`) ||
                        path.basename(t) === path.basename(ap)
                    )
                  )
                  if (overlaps && sg.verifyCommand) {
                    const recheck = spawnSync("sh", ["-c", sg.verifyCommand], {
                      cwd: st.cwd,
                      timeout: 5_000,
                      encoding: "utf8"
                    })
                    const recheckExit = recheck.status ?? 1
                    const stepRes = qSym.landmarkGuard.recordStepCheck(sg.id, recheckExit, st.seq)
                    if (stepRes.regressedLockedSubgoal) {
                      diag.qLandmarkRegressions += 1
                      qSym.regressedSubgoalsCount += 1
                      cues.push(
                        `[Q Landmark Regression: editing ${editedTargets.join(", ")} broke locked subgoal '${sg.title}' (\`${sg.verifyCommand}\` exit=${recheckExit}). Restore invariant immediately.]`
                      )
                    } else if (recheckExit === 0 && qSym.regressedSubgoalsCount > 0) {
                      qSym.regressedSubgoalsCount = Math.max(0, qSym.regressedSubgoalsCount - 1)
                    }
                  }
                }
              }
            }

            // ToolPulse Sliding-Window Warning (2nd occurrence queued in execute.before, #14225)
            const callKey = String(event.id)
            const pendingLoopWarn = st.pendingLoopWarnByCallId.get(callKey)
            if (pendingLoopWarn) {
              st.pendingLoopWarnByCallId.delete(callKey)
              diag.toolPulseCues += 1
              cues.push(pendingLoopWarn)
            }

             // Read-only spin budget (for `psionic` / local <= 32K) and per-turn step budget wrap-up (#14225)
            const isMutatingTool =
              ((toolName === "edit" || toolName === "write" || toolName === "patch") && !isErr) ||
              shellEditedFiles.length > 0
            if (isCompleted && rt.sidecarCoordinator.getMode() !== "off") {
              const goal = st.latestUserTurnText || st.originalUserGoal || ""
              const targetSummary =
                strField(inp, "path", "filePath", "file_path", "command", "pattern") || toolName
              const stepIdx = st.sidecarTrajectorySteps.length + 1
              const matchedGoalTarget = doesToolStepMatchUserGoal(goal, targetSummary)
              if (matchedGoalTarget && st.sidecarTargetFoundAtStep === null) {
                st.sidecarTargetFoundAtStep = stepIdx
              }
              st.sidecarTrajectorySteps.push({
                stepNumber: stepIdx,
                tool: toolName,
                targetPathOrCmd: targetSummary.slice(0, 160),
                mutatedWorkspace: isMutatingTool,
                matchedGoalTarget
              })
              if (st.sidecarTrajectorySteps.length > 48) {
                st.sidecarTrajectorySteps.shift()
              }
              if (stepIdx % 3 === 0) {
                const roleMode = rt.sidecarCoordinator.getRoleEffectiveMode("trajectory_supervisor")
                const pred = evaluateTrajectorySupervisorStep({
                  immutableUserGoal: goal,
                  stepNumber: stepIdx,
                  editEpoch: st.editEpoch,
                  targetFoundAtStep: st.sidecarTargetFoundAtStep,
                  recentSteps: st.sidecarTrajectorySteps,
                  distinctFilesViewed: [...st.viewedAbsPaths]
                })
                diag.sidecarShadowEvaluations += 1
                rt.sidecarCoordinator.recordObservation({
                  sessionId: String(event.sessionID),
                  role: "trajectory_supervisor",
                  mode: roleMode,
                  stepOrTurn: stepIdx,
                  summary: `${pred.topLabel} (step=${stepIdx}, editEpoch=${st.editEpoch})`,
                  prediction: {
                    topLabel: pred.topLabel,
                    probabilities: pred.probabilities,
                    targetFoundAtStep: st.sidecarTargetFoundAtStep
                  }
                })
                // When Role B predicts `escalate_to_frontier`, also record a Role A `<= 2K`-token
                // distilled rescue brief in shadow mode (zero prompt mutation until Quarantine-promoted).
                if (pred.topLabel === "escalate_to_frontier") {
                  const rescueMode = rt.sidecarCoordinator.getRoleEffectiveMode("router_rescue")
                  const memCitations = [...st.trackedFiles.values()]
                    .filter((f) => f.existsAtLastTouch && f.diskHash.length > 0)
                    .slice(0, 12)
                    .map((f) => ({ relPath: f.relPath, diskHash: f.diskHash }))
                  const editedPaths = [...st.trackedFiles.values()]
                    .filter((f) => f.edited)
                    .map((f) => f.relPath)
                  const rescue = buildDistilledFrontierRescueBrief({
                    immutableUserGoal: goal,
                    verifiedMemTraceCitations: memCitations,
                    gitDiffStat:
                      editedPaths.length > 0
                        ? `${editedPaths.length} edited file(s): ${editedPaths.slice(0, 8).join(", ")}`
                        : "(clean working tree)",
                    blockerSummary: `Trajectory Supervisor predicted escalate_to_frontier at step #${stepIdx} (editEpoch=${st.editEpoch}).`
                  })
                  diag.sidecarShadowEvaluations += 1
                  rt.sidecarCoordinator.recordObservation({
                    sessionId: String(event.sessionID),
                    role: "router_rescue",
                    mode: rescueMode,
                    stepOrTurn: stepIdx,
                    summary: `supervisor_rescue (step=${stepIdx}, estTokens=${rescue.estimatedTokens})`,
                    prediction: {
                      trigger: "trajectory_escalate_to_frontier",
                      estimatedTokens: rescue.estimatedTokens,
                      citationCount: memCitations.length
                    }
                  })
                }
                // Only inject tail cue if explicitly Quarantine-promoted (`roleMode === "active"`).
                if (roleMode === "active" && pred.tailCueIfActive) {
                  cues.push(pred.tailCueIfActive)
                }
              }
            }
            if (isMutatingTool) {
              st.consecutiveReadOnlySteps = 0
              st.seenReadOnlyStepKeys.clear()
              st.readOnlySpinCueSent = false
            } else if (isCompleted) {
              const readOnlyKey =
                typeof event.messageID === "string" && event.messageID.length > 0
                  ? `msg:${event.messageID}`
                  : `ctx:${st.contextTurnCount}`
              if (!st.seenReadOnlyStepKeys.has(readOnlyKey)) {
                st.seenReadOnlyStepKeys.add(readOnlyKey)
                st.consecutiveReadOnlySteps += 1
              }
              const currentSpinCap = resolveAgentCapabilityProfile({
                providerID: active.providerID,
                modelID: st.lastProviderID === PSIONIC_PROVIDER_ID ? "inkling-2-mini" : "google/gemini-4-neon",
                contextTokens: active.contextTokens,
                agentRole: String(event.agent ?? "build"),
                dynamicToolsEnabled: cfg.dynamicTools,
                diskToolSpill: cfg.diskToolSpill
              }).readOnlySpinSteps
              if (
                currentSpinCap > 0 &&
                (isPsionic || active.contextTokens <= 32_768) &&
                st.consecutiveReadOnlySteps >= currentSpinCap &&
                !st.readOnlySpinCueSent
              ) {
                st.readOnlySpinCueSent = true
                diag.toolPulseCues += 1
                cues.push(
                  `[Harness: Read-Only Spin Budget] You have run ${st.consecutiveReadOnlySteps} consecutive read-only steps without making an edit. Summarize your plan and apply your first edit now, or answer the user.`
                )
              }
            }

            const maxSteps = cfg.maxTurnSteps
            if (
              isCompleted &&
              !st.isGoalModeTurn &&
              maxSteps > 10 &&
              st.turnStepCount >= maxSteps - 10 &&
              !st.stepWrapUpCueSent
            ) {
              st.stepWrapUpCueSent = true
              diag.toolPulseCues += 1
              const remainingSteps = Math.max(1, maxSteps - st.turnStepCount)
              cues.push(
                `[Harness: Step Budget] ${st.turnStepCount}/${maxSteps} steps used in this turn. Wrap up your remaining edit/verification and reply concisely within the next ${remainingSteps} steps.`
              )
            }

            // Truncated SSE output stream recovery on write/edit/patch tool calls (#14374)
            if (isErr && isWriteOrEditToolCall(toolName, inp)) {
              const errSource = isCompleted ? readToolResultText(event.result) : event.error
              if (isTruncatedStreamError(errSource)) {
                diag.toolPulseCues += 1
                cues.push(STREAM_TRUNCATION_RECOVERY_CUE)
              }
            }

            // ToolPulse Failure Inertia Detection (`2611.19275` Eq. 8-9)
            if (cfg.toolPulse && isErr) {
              const errText = isCompleted ? readToolResultText(event.result) : event.error.message
              const esig = computeToolPulseErrorSig(toolName, errText)
              if (esig === st.lastErrorSig) {
                st.errorInertiaCount += 1
                diag.toolPulseCues += 1
                cues.push(
                  "[ToolPulse: Failure Inertia — identical error repeated with no code change in between. Diagnose the root cause and apply a concrete change before retrying.]"
                )
              } else {
                st.lastErrorSig = esig
                st.errorInertiaCount = 0
              }
            }

            // PMCoder Anti-Spiral BACKTRACK cue (`2608.06811`)
            if (
              cfg.pmCoder &&
              isErr &&
              (st.failStreak >= 2 || st.sameFileChurn >= 2) &&
              st.pmBacktracks < 3
            ) {
              st.pmBacktracks += 1
              diag.pmCoderBacktracks += 1
              cues.push(
                "<system-reminder>[PMCoder Phase: BACKTRACK] Repeated test failure or single-file edit churn detected. STOP patching local symptoms. Run `git diff`, trace the shared root invariant across ALL coupled files/modules in the repo, and fix the underlying invariant cleanly before re-running the full test suite. Do not conclude while tests fail.</system-reminder>"
              )
            }

            if (cues.length > 0) {
              const joinedCues = cues.join("\n")
              if (isCompleted) {
                event.result = appendNoticeToToolResult(event.result, joinedCues)
              } else if (!event.error.message.includes(joinedCues)) {
                event.error = new Tool.Error({
                  message: `${event.error.message}\n${joinedCues}`,
                  ...(event.error.metadata !== undefined ? { metadata: event.error.metadata } : {})
                })
              }
            }

            // Enrich native multimodal PDF `read` results with structured metadata + Unicode text excerpt (#14336)
            if (isCompleted && !isErr && toolName === "read" && Array.isArray(event.result.content)) {
              const hasPdfFilePart = event.result.content.some(
                (part) => part.type === "file" && part.mime.toLowerCase() === "application/pdf"
              )
              if (hasPdfFilePart) {
                const rawPdfPath = strField(inp, "path", "filePath", "file_path")
                if (rawPdfPath) {
                  const { absPath } = resolveToolPath(st.cwd, rawPdfPath)
                  return absPath
                }
              }
            }
            return null
          }),
          (enrichPdfPath) => {
            if (!enrichPdfPath || event.status !== "completed") return Effect.void
            return Effect.promise(async () => {
              try {
                const info = await inspectPdfFile(enrichPdfPath, {
                  pages: "1-12",
                  maxPages: 12,
                  maxChars: 6_000,
                  timeoutMs: 6_000
                })
                const summary = formatPdfSummaryForAgent(info, path.basename(enrichPdfPath), {
                  maxChars: 6_000
                })
                event.result = appendNoticeToToolResult(event.result, summary)
              } catch {
                // Best-effort enrichment: never fail a successful native PDF read.
              }
            })
          }
          )
        )

        // 4. Prompt hook: capture immutable user goal & baseline dirty git paths, reset per-turn FaithCheck receipts & attach bounded `.library/`/handoff recall
  })
