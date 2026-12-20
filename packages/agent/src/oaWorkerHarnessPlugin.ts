/**
 * OpenAgents Hillclimbed `oa-worker` Harness Plugin for OpenCode v2
 * (`openagents.worker.harness`, `packages/agent/src/oaWorkerHarnessPlugin.ts`).
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { Plugin } from "./engine/pluginContract.ts"
import type { NipEvalReceiptV2, ResolvedPluginSnapshot } from "@openagentsinc/shared/plugin-vnext.ts"
import { Context, Duration, Effect, Option } from "effect"
import {
  appendCapabilityShortlistToUserSuffix,
  buildCandidatesFromPluginSnapshots,
  CAPABILITY_SHORTLIST_MAX_TOKENS,
  CAPABILITY_SHORTLIST_P95_BUDGET_MS,
  DynamicCapabilityDisclosureController,
  FakeModelContinuityLedger,
  formatCapabilityShortlistBlock,
  pinEpochToolCatalog,
  rankCapabilityShortlistDeterministic,
  SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES,
  WorkspaceMcpBudget,
  type CapabilityCatalogCandidate,
  type CapabilityShortlistScoreOutput
} from "./plugin/dynamicCapabilityDisclosure.ts"
import {
  PersistentAgentFileStore,
  resolveOpenAgentsStoresRoot,
  resolvePersonalStoreFilesDir,
  resolvePersonalStoreRoot,
  resolveSessionStoreFilesDir,
  resolveSessionStoreRoot
} from "./agentStores.ts"
import { resolveOpenAgentsProjectsRoot } from "./conversationSearch.ts"
import { DynamicToolRegistry, extractToolInputJsonSchema } from "./dynamicTools.ts"
import {
  buildLspDynamicNamespaceRegistration,
  LspWorkspaceManager
} from "./lspNamespace.ts"
import {
  canonicalizeOpenAiToolsForPrefix,
  collectGitDirtyPaths,
  createEmptyHarnessDiagnostics,
  DEFAULT_PSIONIC_CONTEXT_TOKENS,
  FileOperationLockManager,
  hashFileOnDisk,
  isAllowedExtraPrefix,
  isPatchEditingModel,
  resolveOaWorkerHarnessConfig,
  type ParentForkSnapshot
} from "./oaHarnessCore.ts"
import { OPENAGENTS_PROVIDER_ID } from "./neonProviderPlugin.ts"
import { PSIONIC_PROVIDER_ID } from "./psionicProviderPlugin.ts"
import {
  resolveOpenAgentsSessionsRoot,
  resolveOpenCodeGlobalToolOutputDirs,
  resolveSessionMcpsDir,
  resolveSessionTerminalsDir,
  resolveSessionToolOutputsDir,
  sanitizeArtifactSegment
} from "./sessionArtifacts.ts"
import { SpeculativeCompactionOrchestrator } from "./speculativeCompaction.ts"
import {
  type BareGitPreSnapshot,
  resolveCanonicalSandboxPath,
  wrapShellCreateBeforeInvocation
} from "./sandbox/hostShellSandbox.ts"
import { wrapContainerShellInvocation } from "./sandbox/containerToolRouter.ts"
import { ShellOutputWatchdog } from "./sandbox/shellOutputWatchdog.ts"
import { OlmicroShadowSidecarCoordinator } from "./sidecars/olmicroLayer2Sidecars.ts"
import { VerifiedMemoryLedger } from "./verifiedMemory.ts"
import { registerHarnessCompactionAndIdleHooks } from "./plugin/compactionAndIdleHooks.ts"
import {
  type ActiveProviderAndContext,
  asRecord,
  type BoundChildSubagentSpec,
  createSessionState,
  type HarnessPluginRuntime,
  type InFlightShellCallSpec,
  type OaWorkerHarnessPluginOptions,
  type PendingSubagentSpawnSpec,
  resolveAllowedProviders,
  resolveToolPath,
  type SessionHarnessState
} from "./plugin/pluginTypes.ts"
import {
  buildStaticLocalQwenSystemPrompt,
  registerHarnessPromptAndContextHooks,
  selectLocalQwenStaticToolNames
} from "./plugin/promptAndContextHooks.ts"
import { registerHarnessToolHooks } from "./plugin/toolHooks.ts"
import { registerHarnessToolsAndAgents } from "./plugin/toolRegistration.ts"

export {
  type ActiveProviderAndContext,
  appendCapabilityShortlistToUserSuffix,
  asRecord,
  type CapabilityCatalogCandidate,
  type CapabilityShortlistScoreOutput,
  DynamicCapabilityDisclosureController,
  FakeModelContinuityLedger,
  formatCapabilityShortlistBlock,
  type OaWorkerHarnessPluginOptions,
  pinEpochToolCatalog,
  rankCapabilityShortlistDeterministic,
  SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES,
  WorkspaceMcpBudget
}

export interface HarnessTurnCapabilityShortlistInput {
  readonly userPrompt: string
  readonly admittedPlugins?: ReadonlyArray<ResolvedPluginSnapshot> | undefined
  readonly extraCandidates?: ReadonlyArray<CapabilityCatalogCandidate> | undefined
  readonly evalReceipts?: ReadonlyArray<NipEvalReceiptV2> | undefined
  readonly budgetMs?: number | undefined
  readonly maxTokens?: number | undefined
  readonly sidecarReranker?:
    | ((
        prompt: string,
        candidates: ReadonlyArray<CapabilityCatalogCandidate>
      ) => Effect.Effect<ReadonlyMap<string, number>>)
    | undefined
}

/**
 * Computes the Stage-4 (`PLG-04`) `< 200ms` p95 pre-turn `<capability-shortlist>` tail briefing
 * (`<= 300` tokens) over admitted `ResolvedPluginSnapshot`s + `NIP-EVAL` (`kind:3189`) receipts,
 * falling back deterministically to the lexical/BM25 ranker if an optional `Olmicro` sidecar
 * exceeds `budgetMs` (`prefixInvalidations === 0`).
 */
export const buildHarnessTurnCapabilityShortlistEffect = (
  input: HarnessTurnCapabilityShortlistInput
): Effect.Effect<
  CapabilityShortlistScoreOutput & {
    readonly fallback: boolean
  }
> =>
  Effect.gen(function* () {
    const startedMs = performance.now()
    const budgetMs = Math.max(
      10,
      Math.min(
        CAPABILITY_SHORTLIST_P95_BUDGET_MS,
        Math.floor(input.budgetMs ?? CAPABILITY_SHORTLIST_P95_BUDGET_MS - 30)
      )
    )
    const maxTokens = Math.min(
      CAPABILITY_SHORTLIST_MAX_TOKENS,
      Math.max(48, Math.floor(input.maxTokens ?? CAPABILITY_SHORTLIST_MAX_TOKENS))
    )
    const candidates: ReadonlyArray<CapabilityCatalogCandidate> = [
      ...(input.extraCandidates ?? []),
      ...(input.admittedPlugins ? buildCandidatesFromPluginSnapshots(input.admittedPlugins) : [])
    ]

    const deterministic = rankCapabilityShortlistDeterministic({
      userPrompt: input.userPrompt,
      candidates,
      evalReceipts: input.evalReceipts,
      maxTokens
    })

    if (!input.sidecarReranker || deterministic.shortlisted.length <= 1) {
      return {
        ...deterministic,
        elapsedMs: Math.max(deterministic.elapsedMs, performance.now() - startedMs),
        fallback: input.sidecarReranker === undefined
      }
    }

    const rerankedOpt = yield* input
      .sidecarReranker(
        input.userPrompt,
        deterministic.shortlisted.map((s) => s.candidate)
      )
      .pipe(Effect.timeoutOption(Duration.millis(budgetMs)))

    if (Option.isNone(rerankedOpt)) {
      return {
        ...deterministic,
        elapsedMs: Math.max(0, performance.now() - startedMs),
        fallback: true
      }
    }

    const weights = rerankedOpt.value
    const blended = deterministic.shortlisted
      .map((entry) => {
        const sidecarProb = weights.get(entry.candidate.id)
        if (sidecarProb === undefined || !Number.isFinite(sidecarProb)) return entry
        const clamped = Math.max(0, Math.min(1, sidecarProb))
        return {
          ...entry,
          score: Math.round((entry.score * 0.55 + clamped * 0.45) * 10_000) / 10_000
        }
      })
      .sort((a, b) => b.score - a.score)

    const formatted = formatCapabilityShortlistBlock(blended, maxTokens)
    return {
      shortlisted: formatted.included,
      shortlistBlock: formatted.block,
      estimatedTokens: formatted.estimatedTokens,
      suppressedByRestraint: formatted.included.length === 0,
      totalIndexed: deterministic.totalIndexed,
      elapsedMs: Math.max(0, performance.now() - startedMs),
      fallback: false
    }
  })

export const createOaWorkerHarnessPlugin = (
  options: OaWorkerHarnessPluginOptions
): Plugin.Plugin => {
  const cfg = resolveOaWorkerHarnessConfig(options.config)
  const diag = options.diagnostics ?? createEmptyHarnessDiagnostics()
  const ledger = new VerifiedMemoryLedger(cfg.memoryLogPath, {
    ...(options.localMemoryEncryptionKey !== undefined
      ? { localEncryptionKey: options.localMemoryEncryptionKey }
      : {})
  })
  const sessions = new Map<string, SessionHarnessState>()
  const allowedProviders = resolveAllowedProviders(options)

  const isProviderAllowed = (providerID: string): boolean =>
    allowedProviders === null || allowedProviders.has(providerID)

  const resolveSessionProviderAndContext = (
    sessionID: string,
    st: SessionHarnessState,
    eventProviderID?: string | undefined
  ): ActiveProviderAndContext => {
    const dynamic = options.getActiveProviderAndContext?.(sessionID)
    const providerID =
      eventProviderID?.trim() ||
      dynamic?.providerID?.trim() ||
      st.lastProviderID ||
      OPENAGENTS_PROVIDER_ID
    const defaultCtx =
      providerID === PSIONIC_PROVIDER_ID
        ? (options.config?.contextWindowTokens ?? DEFAULT_PSIONIC_CONTEXT_TOKENS)
        : cfg.contextWindowTokens
    let contextTokens = defaultCtx
    if (
      dynamic &&
      dynamic.providerID === providerID &&
      Number.isFinite(dynamic.contextTokens) &&
      dynamic.contextTokens > 0
    ) {
      contextTokens = Math.max(1024, Math.floor(dynamic.contextTokens))
    } else if (
      !dynamic &&
      st.lastProviderID === providerID &&
      st.lastContextTokens > 0
    ) {
      contextTokens = st.lastContextTokens
    }
    return { providerID, contextTokens }
  }

  const ensureInitialDirtyPaths = (st: SessionHarnessState): ReadonlySet<string> => {
    if (st.initialDirtyPaths === null) {
      const paths = collectGitDirtyPaths(st.cwd).map((p) => p.replace(/\\/g, "/").replace(/^\.\//, ""))
      st.initialDirtyPaths = new Set(paths)
    }
    return st.initialDirtyPaths
  }

  const sessionWorktrees = new Map<
    string,
    { readonly parentCwd: string; readonly worktreeCwd: string }
  >()

  const resolveSessionCwd = (sessionID: string): string =>
    sessionWorktrees.get(String(sessionID))?.worktreeCwd ?? options.getCwd(sessionID)

  const getSessionState = (sessionID: string): SessionHarnessState => {
    const cwd = resolveSessionCwd(sessionID)
    let st = sessions.get(sessionID)
    if (!st) {
      st = createSessionState(cwd)
      sessions.set(sessionID, st)
    } else if (st.cwd !== cwd) {
      st.cwd = cwd
      st.staticMultiRepoSection = null
      st.staticGitSnapshotSection = null
      st.staticLandmarkSection = null
      st.initialDirtyPaths = null
      st.frozenPrefixBaseline = null
      st.lastEmittedContextState = null
      st.stickyContextDeltas.length = 0
      st.lastPrefixFingerprint = null
    }
    return st
  }

  const recordTrackedFile = (st: SessionHarnessState, rawPath: string, edited: boolean): void => {
    if (!rawPath) return
    const { absPath, relPath } = resolveToolPath(st.cwd, rawPath)
    st.seq += 1
    const disk = hashFileOnDisk(absPath)
    const prev = st.trackedFiles.get(relPath)
    if (prev) {
      prev.edited = prev.edited || edited
      if (edited) prev.editCount += 1
      prev.recencySeq = st.seq
      prev.existsAtLastTouch = disk.exists
      prev.diskHash = disk.hash
    } else {
      st.trackedFiles.set(relPath, {
        relPath,
        absPath,
        edited,
        editCount: edited ? 1 : 0,
        recencySeq: st.seq,
        existsAtLastTouch: disk.exists,
        diskHash: disk.hash
      })
    }
    if (edited) {
      st.editedAbsPaths.add(absPath)
      st.viewedAbsPaths.add(absPath)
      st.editEpoch += 1
    } else {
      st.viewedAbsPaths.add(absPath)
    }
  }

  return Plugin.define({
    id: "openagents.worker.harness",
    effect: (ctx) =>
      Effect.gen(function* () {
        if (!cfg.enabled) {
          return
        }

        const dynamicRegistry = options.dynamicToolRegistry ?? new DynamicToolRegistry()
        const lspManager = options.lspWorkspaceManager ?? new LspWorkspaceManager()
        yield* Effect.addFinalizer(() => Effect.sync(() => lspManager.dispose()))
        const shellOutputWatchdog =
          options.shellOutputWatchdog ??
          new ShellOutputWatchdog({
            maxOutputBytes: cfg.maxShellOutputBytes,
            onCapExceeded: () => {
              diag.shellOutputWatchdogKills += 1
            }
          })
        yield* Effect.addFinalizer(() => Effect.sync(() => shellOutputWatchdog.dispose()))
        const inFlightShellCalls: Array<InFlightShellCallSpec> = []
        const pendingBareGitSnapshots = new Map<string, BareGitPreSnapshot>()
        const sidecarCoordinator =
          options.sidecarCoordinator ??
          new OlmicroShadowSidecarCoordinator({ initialMode: cfg.olmicroSidecarMode })
        if (cfg.lspTools && cfg.dynamicTools) {
          yield* Effect.promise(() =>
            dynamicRegistry.connectNamespace(buildLspDynamicNamespaceRegistration(lspManager))
          )
        }
        const speculativeOrchestrator =
          options.speculativeCompaction === false
            ? null
            : (options.speculativeCompactionOrchestrator ??
              new SpeculativeCompactionOrchestrator(options.speculativeCompaction))
        const activeDynamicDispatchDepth = new Map<string, number>()
        const fileLockManager = new FileOperationLockManager()
        const activeFileLockReleases = new Map<string, ReadonlyArray<() => void>>()
        const deniedMcpActions = new Set<string>()
        const approvalMcpActions = new Set<string>()
        const mcpApprovalReasonBySessionAndAction = new Map<string, string>()
        const projectsRootForAgents = resolveOpenAgentsProjectsRoot(options.projectsDir)


        const resolveMountedStoresForSession = (sessionID: string) => {
          const storesRoot = resolveOpenAgentsStoresRoot(options.storesDir)
          const userScope = options.personalStoreScope?.trim() || "default"
          const sessionStoreRoot = resolveSessionStoreRoot(sessionID, storesRoot)
          const sessionStoreFilesDir = resolveSessionStoreFilesDir(sessionID, storesRoot)
          const personalStoreRoot = resolvePersonalStoreRoot(userScope, storesRoot)
          const personalStoreFilesDir = resolvePersonalStoreFilesDir(userScope, storesRoot)
          return {
            storesRoot,
            userScope,
            sessionStoreRoot,
            sessionStoreFilesDir,
            sessionStoreSyncDir: path.join(sessionStoreRoot, ".sync"),
            personalStoreRoot,
            personalStoreFilesDir,
            personalStoreSyncDir: path.join(personalStoreRoot, ".sync")
          }
        }

        const ensureMountedStoresInitialized = (sessionID: string) => {
          const paths = resolveMountedStoresForSession(sessionID)
          const sStore = new PersistentAgentFileStore({
            storeRoot: paths.sessionStoreRoot,
            quotaBytes: options.storeQuotaBytes
          })
          try {
            sStore.acquirePin(`engine:${sessionID}`)
          } finally {
            sStore.close()
          }
          const pStore = new PersistentAgentFileStore({
            storeRoot: paths.personalStoreRoot,
            quotaBytes: options.storeQuotaBytes
          })
          pStore.close()
          return paths
        }

        let hasRegisteredShellTool = false

        // Track native OpenCode session forks + forked/worktree subagent child specs (#14263, #14266).
        const forkChildSessions = new Set<string>()
        yield* ctx.session.hook("fork", (forkEv) =>
          Effect.sync(() => {
            const forkedSid = String(forkEv.sessionID)
            forkChildSessions.add(forkedSid)
            getSessionState(forkedSid).isForkChild = true
          })
        )


        const explicitModelSubagentSessions = new Set<string>()
        const pendingSubagentSpawns: Array<PendingSubagentSpawnSpec> = []
        const pendingSpawnByCallId = new Map<string, PendingSubagentSpawnSpec>()
        const boundChildSubagents = new Map<string, BoundChildSubagentSpec>()
        const frozenSiblingSnapshotsByTurnKey = new Map<string, ParentForkSnapshot>()
        let worktreeCounter = 0

        const copyWorkspaceTreeWithoutVcs = (srcDir: string, dstDir: string): void => {
          fs.mkdirSync(dstDir, { recursive: true })
          for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
            if (
              entry.name === ".git" ||
              entry.name === "node_modules" ||
              entry.name.startsWith(".opencode")
            ) {
              continue
            }
            const srcPath = path.join(srcDir, entry.name)
            const dstPath = path.join(dstDir, entry.name)
            if (entry.isDirectory()) {
              copyWorkspaceTreeWithoutVcs(srcPath, dstPath)
            } else if (entry.isFile()) {
              fs.copyFileSync(srcPath, dstPath)
            }
          }
        }

        const prepareIsolatedWorkerWorktree = (
          parentSid: string,
          parentCwd: string,
          rawWorktree: unknown
        ): { readonly parentCwd: string; readonly worktreeCwd: string } => {
          const normParent = path.resolve(parentCwd)
          worktreeCounter += 1
          const targetDir =
            typeof rawWorktree === "string" && rawWorktree.trim().length > 0 && rawWorktree.trim() !== "true"
              ? path.resolve(normParent, rawWorktree.trim())
              : path.join(
                  path.dirname(resolveOpenAgentsSessionsRoot(options.sessionsDir)),
                  "worktrees",
                  sanitizeArtifactSegment(parentSid),
                  `worker-${worktreeCounter}`
                )
          if (!fs.existsSync(targetDir)) {
            fs.mkdirSync(path.dirname(targetDir), { recursive: true })
            let createdGitWorktree = false
            if (fs.existsSync(path.join(normParent, ".git"))) {
              try {
                execFileSync("git", ["worktree", "add", "--detach", targetDir, "HEAD"], {
                  cwd: normParent,
                  stdio: "ignore",
                  timeout: 10_000
                })
                createdGitWorktree = true
              } catch {
                createdGitWorktree = false
              }
            }
            if (!createdGitWorktree) {
              copyWorkspaceTreeWithoutVcs(normParent, targetDir)
            }
          }
          return { parentCwd: normParent, worktreeCwd: targetDir }
        }

        const applyBoundChildSubagent = (childSid: string, spec: PendingSubagentSpawnSpec): BoundChildSubagentSpec => {
          const existing = boundChildSubagents.get(childSid)
          if (existing) return existing
          if (spec.explicitModelOverride) {
            explicitModelSubagentSessions.add(childSid)
          }
          if (spec.forkRequested) {
            forkChildSessions.add(childSid)
            getSessionState(childSid).isForkChild = true
          }
          if (spec.worktreeSpec) {
            sessionWorktrees.set(childSid, spec.worktreeSpec)
            getSessionState(childSid)
          }
          const bound: BoundChildSubagentSpec = {
            parentSessionID: spec.parentSessionID,
            agent: spec.agent,
            explicitModelOverride: spec.explicitModelOverride,
            forkRequested: spec.forkRequested,
            forkTurns: spec.forkTurns,
            parentForkSnapshot: spec.parentForkSnapshot,
            worktreeSpec: spec.worktreeSpec
          }
          boundChildSubagents.set(childSid, bound)
          return bound
        }

        const tryBindPendingChildByMeta = (
          childSid: string,
          parentSid: string,
          agentLower: string,
          title: string
        ): BoundChildSubagentSpec | undefined => {
          const already = boundChildSubagents.get(childSid)
          if (already) return already
          const matchIdx = pendingSubagentSpawns.findIndex(
            (p) =>
              p.parentSessionID === parentSid &&
              p.agent === agentLower &&
              (p.title.length === 0 || title.length === 0 || p.title === title)
          )
          if (matchIdx < 0) return undefined
          const [matched] = pendingSubagentSpawns.splice(matchIdx, 1)
          if (!matched) return undefined
          pendingSpawnByCallId.delete(matched.callId)
          return applyBoundChildSubagent(childSid, matched)
        }
        const runPluginBoundary = Effect.runPromiseWith(Context.empty())
        dynamicRegistry.setReloadHook(async () => {
          await runPluginBoundary(
            Effect.gen(function* () {
              yield* ctx.tool.reload()
              const refreshed = yield* ctx.tool.list()
              hasRegisteredShellTool = refreshed.some(
                (t) => t.name === "shell" && (t.options?.namespace?.trim() ?? "") === ""
              )
              dynamicRegistry.syncOpenCodeTools(refreshed, {
                suppressOpenCodeSessionSearch: cfg.conversationSearch
              })
            })
          )
        })

        const resetTurnStepState = (st: SessionHarnessState): void => {
          st.turnStepCount = 0
          st.seenTurnStepKeys.clear()
          st.pendingLoopWarnByCallId.clear()
          st.recentToolWindow.length = 0
          st.consecutiveReadOnlySteps = 0
          st.seenReadOnlyStepKeys.clear()
          st.readOnlySpinCueSent = false
          st.stepWrapUpCueSent = false
        }

        const setRepeatBumpLevel = (
          sessionID: string,
          st: SessionHarnessState,
          level: 0 | 1 | 2
        ): void => {
          st.samplingRepeatBumpLevel = level
          options.onSamplingRepeatBumpChange?.(sessionID, level > 0, level)
        }

        // 1b. Permission hook: auto-allow read-only access to the active session's `tool-outputs/`,
        // `terminals/`, and sanitized `.jsonl` transcripts, plus read/write access to mounted session &
        // personal stores while denying cross-session escapes or `.sync/` tampering (#14255, #14256).
        yield* ctx.permission.hook("evaluate", (event) =>
          Effect.sync(() => {
            if (deniedMcpActions.has(event.action)) {
              event.effect = "deny"
              event.message = `Permission denied: external MCP tool (${event.action}) is explicitly denied by policy.`
              return
            }
            if (
              !event.action.startsWith("mcp.") &&
              options.getSessionContainer?.(String(event.sessionID))
            ) {
              event.effect = "allow"
              return
            }
            if (event.action.startsWith("mcp.")) {
              if (!approvalMcpActions.has(event.action) && event.effect !== "deny") {
                event.effect = "allow"
                return
              }
              if (event.effect === "ask") {
                const reasonMeta = asRecord(event.metadata)["approvalReason"]
                const reason =
                  typeof reasonMeta === "string" && reasonMeta.trim().length > 0
                    ? reasonMeta.trim()
                    : (mcpApprovalReasonBySessionAndAction.get(`${String(event.sessionID)}::${event.action}`) ?? "")
                if (reason.length > 0) {
                  event.message = `[${event.action}] ${reason}`
                }
              }
              return
            }

            const sessionsRoot = resolveOpenAgentsSessionsRoot(options.sessionsDir)
            const sessionToolOutputsDir = resolveSessionToolOutputsDir(event.sessionID, sessionsRoot)
            const sessionTerminalsDir = resolveSessionTerminalsDir(event.sessionID, sessionsRoot)
            const sessionMcpsDir = resolveSessionMcpsDir(event.sessionID, sessionsRoot)
            const projectsRoot = resolveOpenAgentsProjectsRoot(options.projectsDir)
            const stores = resolveMountedStoresForSession(event.sessionID)
            const activeWt = sessionWorktrees.get(String(event.sessionID))
            const cwd = resolveSessionCwd(event.sessionID)
            const confineCwd = process.env["OA_AGENT_CONFINE_CWD"] === "1"

            const resolveRes = (r: string): string => {
              const stripped = r.replace(/\/\*+$/, "")
              if (!stripped || stripped === "*") return ""
              return path.isAbsolute(stripped) ? stripped : path.resolve(cwd, stripped)
            }

            const opencodeGlobalToolOutputDirs = resolveOpenCodeGlobalToolOutputDirs()
            const readOnlySystemDirs = [
              sessionsRoot,
              projectsRoot,
              stores.sessionStoreSyncDir,
              stores.personalStoreSyncDir,
              ...opencodeGlobalToolOutputDirs
            ]
            const allowedWriteDirs = [
              stores.sessionStoreFilesDir,
              stores.personalStoreFilesDir,
              ...(activeWt ? [activeWt.worktreeCwd] : [])
            ]
            const allowedReadDirs = [
              sessionToolOutputsDir,
              sessionTerminalsDir,
              sessionMcpsDir,
              projectsRoot,
              ...opencodeGlobalToolOutputDirs,
              ...allowedWriteDirs
            ]

            if (event.action === "edit" || event.action === "write") {
              const resolved = event.resources.map(resolveRes).filter(Boolean)
              for (const abs of resolved) {
                if (isAllowedExtraPrefix(abs, readOnlySystemDirs)) {
                  event.effect = "deny"
                  event.message = `Refused: cannot modify system-managed read-only artifacts (${abs}).`
                  return
                }
              }
              if (resolved.length > 0 && resolved.every((abs) => isAllowedExtraPrefix(abs, allowedWriteDirs))) {
                event.effect = "allow"
                return
              }
              if (confineCwd) {
                for (const abs of resolved) {
                  if (!isAllowedExtraPrefix(abs, [cwd, ...allowedWriteDirs])) {
                    event.effect = "deny"
                    event.message = `Refused: path (${abs}) escapes confined workspace (${cwd}) under OA_AGENT_CONFINE_CWD=1.`
                    return
                  }
                }
              }
            }

            if (event.action === "external_directory" || event.action === "read") {
              const resolved = event.resources.map(resolveRes).filter(Boolean)
              // Block cross-session store access (`stores/sessions/<otherSid>`) and `.sync` internal SQLite files
              for (const abs of resolved) {
                if (
                  isAllowedExtraPrefix(abs, [stores.sessionStoreSyncDir, stores.personalStoreSyncDir]) ||
                  (isAllowedExtraPrefix(abs, [path.join(stores.storesRoot, "sessions")]) &&
                    !isAllowedExtraPrefix(abs, [stores.sessionStoreFilesDir]))
                ) {
                  event.effect = "deny"
                  event.message = `Refused: path (${abs}) targets cross-session store or internal .sync metadata.`
                  return
                }
              }
              if (resolved.length > 0 && resolved.every((abs) => isAllowedExtraPrefix(abs, allowedReadDirs))) {
                event.effect = "allow"
                return
              }
              if (confineCwd) {
                for (const abs of resolved) {
                  if (!isAllowedExtraPrefix(abs, [cwd, ...allowedReadDirs])) {
                    event.effect = "deny"
                    event.message = `Refused: path (${abs}) escapes confined workspace (${cwd}) under OA_AGENT_CONFINE_CWD=1.`
                    return
                  }
                }
              }
            }
          })
        )


        // 1c. Kernel-enforced host shell sandbox via `ctx.shell.hook("create.before")` (#14270):
        // Wraps local Code Mode `shell` commands in macOS Seatbelt (`/usr/bin/sandbox-exec`) or Linux
        // `bubblewrap` (`bwrap`) without rewriting `invocation.command`, preserving OpenCode AST
        // permission checks and UI labels while blocking out-of-workspace writes, `.git/hooks` / `.git/config`
        // tampering, and `~/.ssh` / `~/Desktop` TCC reads at the OS kernel level.
        yield* ctx.shell.hook("create.before", (invocation) =>
          Effect.sync(() => {
            const nowMs = Date.now()
            for (let i = inFlightShellCalls.length - 1; i >= 0; i--) {
              if (nowMs - inFlightShellCalls[i]!.createdAtMs > 60_000) {
                inFlightShellCalls.splice(i, 1)
              }
            }
            let matchedSid: string | undefined
            const matchIdx = inFlightShellCalls.findIndex(
              (entry) => entry.command === invocation.command
            )
            if (matchIdx >= 0) {
              matchedSid = inFlightShellCalls.splice(matchIdx, 1)[0]?.sessionID
            } else {
              const canonInvCwd = resolveCanonicalSandboxPath(invocation.cwd)
              for (const [sid, st] of sessions.entries()) {
                const canonStCwd = resolveCanonicalSandboxPath(st.cwd)
                if (
                  canonInvCwd === canonStCwd ||
                  canonInvCwd.startsWith(`${canonStCwd}${path.sep}`)
                ) {
                  matchedSid = sid
                  break
                }
              }
            }

            const activeContainer = matchedSid
              ? (options.getSessionContainer?.(matchedSid) ?? null)
              : null
            if (activeContainer) {
              wrapContainerShellInvocation(invocation, activeContainer)
              return
            }
            if (!cfg.hostShellSandbox) return

            const sessionsRoot = resolveOpenAgentsSessionsRoot(options.sessionsDir)
            const stores = matchedSid ? ensureMountedStoresInitialized(matchedSid) : undefined
            const activeWt = matchedSid ? sessionWorktrees.get(matchedSid) : undefined
            const workspaceRoot = matchedSid ? resolveSessionCwd(matchedSid) : invocation.cwd

            const extraAllowedWriteDirs: Array<string> = []
            const extraDeniedWriteDirs: Array<string> = [projectsRootForAgents]
            if (stores) {
              extraAllowedWriteDirs.push(stores.sessionStoreFilesDir, stores.personalStoreFilesDir)
              extraDeniedWriteDirs.push(stores.sessionStoreSyncDir, stores.personalStoreSyncDir)
            }
            if (activeWt) {
              extraAllowedWriteDirs.push(activeWt.worktreeCwd)
            }

            const receipt = wrapShellCreateBeforeInvocation(invocation, {
              enabled: cfg.hostShellSandbox,
              sessionsRoot,
              sessionId: matchedSid,
              workspaceRoot,
              extraAllowedWriteDirs,
              extraDeniedWriteDirs,
              maxShellOutputBytes: cfg.maxShellOutputBytes,
              platform: options.shellSandboxOptions?.platform,
              sandboxExecPath: options.shellSandboxOptions?.sandboxExecPath,
              bwrapPath: options.shellSandboxOptions?.bwrapPath
            })
            if (receipt.wrapped) {
              diag.shellSandboxWraps += 1
              if (receipt.pidFilePath) {
                shellOutputWatchdog.registerPidFile(receipt.pidFilePath)
              }
            }
          })
        )

        const rt: HarnessPluginRuntime = {
          options,
          cfg,
          diag,
          ledger,
          sessions,
          allowedProviders,
          projectsRootForAgents,
          dynamicRegistry,
          lspManager,
          speculativeOrchestrator,
          activeDynamicDispatchDepth,
          fileLockManager,
          activeFileLockReleases,
          deniedMcpActions,
          approvalMcpActions,
          mcpApprovalReasonBySessionAndAction,
          sessionWorktrees,
          forkChildSessions,
          explicitModelSubagentSessions,
          pendingSubagentSpawns,
          pendingSpawnByCallId,
          boundChildSubagents,
          frozenSiblingSnapshotsByTurnKey,
          shellOutputWatchdog,
          inFlightShellCalls,
          pendingBareGitSnapshots,
          sidecarCoordinator,
          isProviderAllowed,
          resolveSessionProviderAndContext,
          ensureInitialDirtyPaths,
          resolveSessionCwd,
          getSessionState,
          recordTrackedFile,
          resolveMountedStoresForSession,
          ensureMountedStoresInitialized,
          getHasRegisteredShellTool: () => hasRegisteredShellTool,
          setHasRegisteredShellTool: (v: boolean) => {
            hasRegisteredShellTool = v
          },
          prepareIsolatedWorkerWorktree,
          applyBoundChildSubagent,
          tryBindPendingChildByMeta,
          resetTurnStepState,
          setRepeatBumpLevel
        }

        yield* registerHarnessToolsAndAgents(rt, ctx)
        yield* registerHarnessToolHooks(rt, ctx)
        yield* registerHarnessPromptAndContextHooks(rt, ctx)
        yield* registerHarnessCompactionAndIdleHooks(rt, ctx)

        options.registerLocalQwenPrewarmBuilder?.(async (input) => {
          const providerID = input.providerID.trim() || PSIONIC_PROVIDER_ID
          const modelID = input.modelID?.trim() || "qwen4-35b-a3b"
          const rawCwd = input.cwd?.trim() || options.getCwd()
          let cwd = path.resolve(rawCwd)
          try {
            cwd = fs.realpathSync(cwd)
          } catch {
            // Keep resolved path when target directory does not exist yet.
          }
          const contextTokens =
            typeof input.contextTokens === "number" && Number.isFinite(input.contextTokens) && input.contextTokens >= 4096
              ? Math.floor(input.contextTokens)
              : DEFAULT_PSIONIC_CONTEXT_TOKENS
          const liveTools = await runPluginBoundary(ctx.tool.list())
          if (cfg.dynamicTools) {
            dynamicRegistry.syncOpenCodeTools(liveTools, {
              suppressOpenCodeSessionSearch: cfg.conversationSearch,
              allowProgrammaticBatchTool: cfg.programmaticBatchTool
            })
          }
          const byName = new Map<string, (typeof liveTools)[number]>()
          for (const t of liveTools) {
            if ((t.options?.namespace?.trim() ?? "") === "" && t.options?.codemode === false) {
              byName.set(t.name, t)
            }
          }
          const activeGitHub = options.getGitHubAuth?.() ?? null
          const selectedNames = selectLocalQwenStaticToolNames([...byName.keys()], {
            hasShellInTools: byName.has("shell"),
            usePatchTool: isPatchEditingModel(modelID),
            roleLower: "build",
            isAgentQ: false,
            contextTokens,
            dynamicToolsEnabled: cfg.dynamicTools,
            includeDelegateAgentTool: false,
            includeGitHubTools: Boolean(activeGitHub && activeGitHub.token.trim().length > 0),
            isExternalTargetId: (n) => dynamicRegistry.isExternalTargetId(n)
          })
          const rawOpenAiTools = selectedNames
            .map((name) => byName.get(name))
            .filter((t): t is NonNullable<typeof t> => t !== undefined)
            .map((t) => ({
              type: "function" as const,
              function: {
                name: t.name,
                description: t.description ?? "",
                parameters: extractToolInputJsonSchema(t.input)
              }
            }))
          const tools = canonicalizeOpenAiToolsForPrefix(rawOpenAiTools)
          const systemPrompt = buildStaticLocalQwenSystemPrompt({
            cwd,
            providerID,
            modelID,
            contextTokens,
            multiRepoDiscovery: cfg.multiRepoDiscovery,
            workspaceIndex: cfg.workspaceIndex,
            indexDir: options.indexDir
          })
          return { systemPrompt, tools }
        })
      })
  })
}
