// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 Antigravity external delegate manager #14344).
import { execFile } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { promisify } from "node:util"
import type { AcpMcpServer } from "@openagentsinc/effect-acp"
import {
  AntigravityConfigOptionsCache,
  normalizeAcpModelSelection
} from "@openagentsinc/shared/provider-adapter-core.ts"
import type {
  EngineSubagentActivityDelta,
  EngineSubagentActivityItem,
  EngineSubagentDetail,
  EngineSubagentSnapshot,
  EngineSubagentStatus,
  ExternalSubagentAdapter,
  ExternalSubagentEvent
} from "../engine/engineTypes.ts"
import {
  AcpAgentRunner,
  type AcpRunnerStreamEvent
} from "./antigravityAcpRunner.ts"
import {
  AntigravityQuotaCache,
  AutoResumeAfterUsageLimitScheduler,
  buildAntigravitySubprocessEnv,
  isAntigravityQuotaAccessDeniedError,
  readAntigravityUsageQuota,
  startAntigravityOAuthLogin,
  type AntigravityOAuthLoginSession
} from "./antigravityAuth.ts"
import {
  ANTIGRAVITY_DELEGATE_PERMISSION_PREFIX,
  ANTIGRAVITY_DELEGATE_RUNTIME_TAG,
  ANTIGRAVITY_DELEGATE_SUBAGENT_PREFIX,
  MIN_ANTIGRAVITY_ACP_VERSION,
  type AntigravityDelegateConfig,
  type AntigravityDelegateRunOutcome,
  type AntigravityDelegateRunRequest,
  type AntigravityDelegateStatus,
  type AntigravityDiscoveredModel,
  type AntigravityExecutionMode,
  type AntigravityQuotaBucket,
  type AntigravityTierMetadata
} from "./antigravityDelegateTypes.ts"
import { isSafeWorktreeConfinedApproval } from "./worktreeConfinement.ts"
import {
  fetchAntigravityReleaseManifest,
  installOrUpdateAntigravityCli,
  normalizeAntigravityRuntimeError,
  readManagedActiveRecord,
  resolveAntigravityBinaryPath,
  type ResolvedAntigravityBinary
} from "./antigravityInstaller.ts"
import type { CreateGitWorktreeFn } from "./claudeDelegateEnv.ts"
import {
  resolveLoginShellEnv
} from "./shellEnv.ts"

const execFileAsync = promisify(execFile)

async function defaultCreateAgyWorktree(
  cwd: string,
  branchName: string
): Promise<{
  readonly ok: boolean
  readonly path?: string
  readonly branch?: string
  readonly error?: string
}> {
  const trimmed = branchName.trim()
  if (trimmed.startsWith("-")) {
    return { ok: false, error: "Worktree branch name cannot start with '-'." }
  }
  const clean = trimmed.replace(/[^a-zA-Z0-9._/-]/g, "-")
  if (!clean) return { ok: false, error: "Worktree branch name is required." }
  const slug = clean.replace(/[/]+/g, "-").slice(0, 48)
  const canonRoot = (() => {
    try {
      return fs.realpathSync(path.resolve(cwd))
    } catch {
      return path.resolve(cwd)
    }
  })()
  const parent = path.dirname(canonRoot)
  const base = path.basename(canonRoot)
  const targetDir = path.join(parent, `${base}-wt-${slug}`)
  if (fs.existsSync(targetDir)) {
    return { ok: false, error: `Worktree directory already exists: ${targetDir}` }
  }
  try {
    await execFileAsync(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "filter.lfs.process=",
        "-c",
        "filter.lfs.smudge=",
        "-c",
        "filter.lfs.clean=",
        "worktree",
        "add",
        "-b",
        clean,
        targetDir
      ],
      {
        cwd: canonRoot,
        timeout: 8_000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", SSH_CONNECTION: "1" }
      }
    )
    return { ok: true, path: targetDir, branch: clean }
  } catch (err) {
    const stderr =
      err && typeof err === "object" && "stderr" in err && typeof err.stderr === "string"
        ? err.stderr.trim()
        : ""
    return {
      ok: false,
      error: stderr || (err instanceof Error ? err.message : "git worktree add failed")
    }
  }
}

interface TrackedAntigravityRun {
  readonly id: string
  readonly conversationId: string
  readonly parentSessionId: string
  readonly description: string
  readonly prompt: string
  readonly directory: string
  readonly worktreePath: string | undefined
  readonly startedAtMs: number
  endedAtMs: number | null
  status: EngineSubagentStatus
  agySessionId: string | null
  toolCount: number
  currentAction: string
  waitingPermission: boolean
  reply: string
  errorText: string
  outputTokens: number
  thoughtTokens: number
  contextUsedTokens: number
  contextWindowSize: number
  activity: Array<EngineSubagentActivityItem>
  nextActSeq: number
  runner: AcpAgentRunner | null
}

interface PendingDelegatePermission {
  readonly externalId: string
  readonly runId: string
  readonly runnerRequestId: string
  readonly runner: AcpAgentRunner
}

interface PendingDelegateQuestion {
  readonly externalId: string
  readonly runId: string
  readonly runnerRequestId: string
  readonly runner: AcpAgentRunner
}

export interface AntigravityDelegateManagerDeps {
  readonly appVersion?: string | undefined
  readonly homeDir?: string | undefined
  readonly runtimeRootDir?: string | undefined
  readonly profilesRootDir?: string | undefined
  readonly getConfig: () => AntigravityDelegateConfig
  readonly getApiKey: () => string | null
  readonly getDefaultCwd: () => string
  readonly getActiveConversationId: () => string
  readonly getActiveSessionId: () => string | null
  readonly getMcpServers?:
    | ((opts?: {
        readonly repoRoot?: string | undefined
        readonly parentSessionId?: string | undefined
        readonly geminiHome?: string | undefined
      }) => ReadonlyArray<AcpMcpServer>)
    | undefined
  readonly enableWarmRouterPool?: boolean | undefined
  readonly warmPoolIdleTtlMs?: number | undefined
  readonly nextTicket: () => number
  readonly emitEvent: (event: ExternalSubagentEvent) => void
  readonly onRunCompleted?:
    | ((outcome: AntigravityDelegateRunOutcome, req: AntigravityDelegateRunRequest) => void)
    | undefined
  readonly resolveEnv?: (() => Promise<Record<string, string>>) | undefined
  readonly createWorktree?: CreateGitWorktreeFn | undefined
  readonly runnerFactory?: ((opts: ConstructorParameters<typeof AcpAgentRunner>[0]) => AcpAgentRunner) | undefined
  readonly fetchFn?: typeof fetch | undefined
  readonly openExternalUrl?: ((url: string) => Promise<void> | void) | undefined
  readonly log?: ((level: "info" | "warn" | "error", message: string) => void) | undefined
}

export class AntigravityDelegateManager implements ExternalSubagentAdapter {
  readonly idPrefix = ANTIGRAVITY_DELEGATE_SUBAGENT_PREFIX
  private readonly deps: AntigravityDelegateManagerDeps
  private readonly quotaCache: AntigravityQuotaCache
  private readonly configCache = new AntigravityConfigOptionsCache(60_000)
  private readonly autoResume = new AutoResumeAfterUsageLimitScheduler()

  private readonly runs = new Map<string, TrackedAntigravityRun>()
  private readonly pendingPermissions = new Map<string, PendingDelegatePermission>()
  private readonly pendingQuestions = new Map<string, PendingDelegateQuestion>()
  private readonly idleWaitersByRunId = new Map<string, Set<() => void>>()
  private readonly warmPool = new Map<
    string,
    Array<{
      readonly fingerprint: string
      readonly runner: AcpAgentRunner
      busy: boolean
      currentEventListener: ((event: AcpRunnerStreamEvent) => void) | null
      idleTimer: ReturnType<typeof setTimeout> | null
    }>
  >()
  private readonly crashHistoryByFingerprint = new Map<string, Array<number>>()
  private warmReuseCount = 0
  private circuitBreakerTrips = 0

  private lastResolvedBinary: ResolvedAntigravityBinary | null = null
  private cachedTier: AntigravityTierMetadata | null = null
  private cachedModels: ReadonlyArray<AntigravityDiscoveredModel> = []
  private cachedModes: ReadonlyArray<AntigravityExecutionMode> = ["default", "accept-edits", "auto", "plan"]
  private cachedQuotaBuckets: ReadonlyArray<AntigravityQuotaBucket> = []
  private usageAccessDenied = false
  private lastAuthFingerprint = ""
  private latestManifestVersion: string | null = null
  private installInProgress = false
  private activeLogin: AntigravityOAuthLoginSession | null = null
  private lastError: string | null = null
  private lastStatus: AntigravityDelegateStatus | null = null
  private closed = false

  constructor(deps: AntigravityDelegateManagerDeps) {
    this.deps = deps
    this.quotaCache = new AntigravityQuotaCache({ ttlMs: 5 * 60_000 })
  }

  getConfig(): AntigravityDelegateConfig {
    return this.deps.getConfig()
  }

  getStatus(): AntigravityDelegateStatus {
    if (this.lastStatus) return this.lastStatus
    const activeManaged = readManagedActiveRecord(this.deps.runtimeRootDir)
    const fallbackResolved: ResolvedAntigravityBinary =
      this.lastResolvedBinary ??
      (activeManaged
        ? {
            binaryPath: activeManaged.binaryPath,
            source: "managed",
            detectedVersion: activeManaged.version,
            minVersionMet: true,
            error: null
          }
        : {
            binaryPath: null,
            source: null,
            detectedVersion: null,
            minVersionMet: false,
            error: null
          })
    return this.buildStatusSnapshot(fallbackResolved)
  }

  getActiveRunCount(): number {
    return this.activeRunCount()
  }

  getWarmPoolStats(): {
    readonly warmIdleRunners: number
    readonly warmReuseCount: number
    readonly circuitBreakerTrips: number
  } {
    let idle = 0
    for (const list of this.warmPool.values()) {
      for (const item of list) {
        if (!item.busy) idle += 1
      }
    }
    return {
      warmIdleRunners: idle,
      warmReuseCount: this.warmReuseCount,
      circuitBreakerTrips: this.circuitBreakerTrips
    }
  }

  private resolveIdleWaiters(runId: string): void {
    const set = this.idleWaitersByRunId.get(runId)
    if (!set) return
    this.idleWaitersByRunId.delete(runId)
    for (const fn of set) fn()
  }

  async awaitIdle(subagentId: string): Promise<void> {
    const run = this.runs.get(subagentId.trim())
    if (!run || run.status !== "running") return
    await new Promise<void>((resolve) => {
      let set = this.idleWaitersByRunId.get(run.id)
      if (!set) {
        set = new Set()
        this.idleWaitersByRunId.set(run.id, set)
      }
      set.add(resolve)
    })
  }

  private activeRunCount(): number {
    let n = 0
    for (const r of this.runs.values()) {
      if (r.status === "running") n += 1
    }
    return n
  }

  private isAuthConfigured(cfg: AntigravityDelegateConfig, hasApiKey: boolean): boolean {
    switch (cfg.authMode) {
      case "api_key":
        return hasApiKey
      case "vertex_adc":
        return cfg.gcpProject.trim().length > 0
      case "oauth_personal":
      case "oauth_business":
        return true
    }
  }

  private buildStatusSnapshot(resolved: ResolvedAntigravityBinary): AntigravityDelegateStatus {
    const cfg = this.deps.getConfig()
    const hasApiKey = Boolean(this.deps.getApiKey()?.trim())
    const installed = resolved.binaryPath !== null
    const minVersionMet = resolved.minVersionMet
    const configured = this.isAuthConfigured(cfg, hasApiKey)
    const ready = installed && minVersionMet && configured && !this.installInProgress

    const status: AntigravityDelegateStatus = {
      enabled: cfg.enabled,
      installed,
      configured,
      ready,
      binaryPath: resolved.binaryPath,
      binarySource: resolved.source,
      detectedVersion: resolved.detectedVersion,
      latestAvailableVersion: this.latestManifestVersion,
      minVersionMet,
      authMode: cfg.authMode,
      profileMode: cfg.profileMode,
      hasApiKey,
      tierName: this.cachedTier?.name ?? null,
      tierId: this.cachedTier?.id ?? null,
      tierUpgradeUri: this.cachedTier?.upgradeUri ?? null,
      quotaBuckets: this.cachedQuotaBuckets,
      availableModels: this.cachedModels,
      availableModes: this.cachedModes,
      activeRuns: this.activeRunCount(),
      installInProgress: this.installInProgress,
      loginInProgress: this.activeLogin !== null,
      awaitingAuthCodePaste: this.activeLogin?.awaitingCodePaste ?? false,
      error: this.lastError ?? resolved.error,
      checkedAtMs: Date.now()
    }
    this.lastStatus = status
    return status
  }

  private clearPendingInteractionsForRun(runId: string): void {
    for (const [extId, perm] of [...this.pendingPermissions.entries()]) {
      if (perm.runId === runId) {
        this.pendingPermissions.delete(extId)
      }
    }
    for (const [extId, q] of [...this.pendingQuestions.entries()]) {
      if (q.runId === runId) {
        this.pendingQuestions.delete(extId)
      }
    }
  }

  async probe(opts?: { readonly forceQuotaRefresh?: boolean | undefined }): Promise<AntigravityDelegateStatus> {
    const cfg = this.deps.getConfig()
    const apiKey = this.deps.getApiKey()
    const authFp = `${cfg.authMode}:${cfg.profileMode}:${cfg.gcpProject}:${Boolean(apiKey?.trim())}`
    if (authFp !== this.lastAuthFingerprint) {
      this.lastAuthFingerprint = authFp
      this.usageAccessDenied = false
      this.quotaCache.invalidate()
    }
    const baseEnv = await (this.deps.resolveEnv ?? (() => resolveLoginShellEnv()))()
    const resolved = await resolveAntigravityBinaryPath({
      customBinaryPath: cfg.binaryPath,
      runtimesDir: this.deps.runtimeRootDir,
      ...(this.deps.resolveEnv ? { env: baseEnv } : {})
    })
    this.lastResolvedBinary = resolved

    if (this.deps.fetchFn !== undefined || !this.latestManifestVersion) {
      await fetchAntigravityReleaseManifest({ fetchImpl: this.deps.fetchFn })
        .then((m) => {
          this.latestManifestVersion = m.version
        })
        .catch(() => {
          // Offline / manifest check is best-effort
        })
    }

    if (resolved.binaryPath && resolved.minVersionMet) {
      const launchEnv = buildAntigravitySubprocessEnv({
        baseEnv,
        authMode: cfg.authMode,
        profileMode: cfg.profileMode,
        profilesRootDir: this.deps.profilesRootDir,
        apiKey,
        gcpProject: cfg.gcpProject,
        gcpLocation: cfg.gcpLocation
      })
      if (cfg.authMode !== "oauth_personal" && cfg.authMode !== "oauth_business") {
        this.cachedQuotaBuckets = []
        this.quotaCache.clear()
      } else if (!this.usageAccessDenied) {
        const buckets = await this.quotaCache.getOrRefresh(
          () =>
            readAntigravityUsageQuota({
              binaryPath: resolved.binaryPath!,
              authMode: cfg.authMode,
              launchEnv,
              detectedVersion: resolved.detectedVersion,
              usageAccessAllowed: () => !this.usageAccessDenied,
              onAccessDenied: () => {
                this.usageAccessDenied = true
                this.cachedQuotaBuckets = []
                this.quotaCache.clear()
              }
            }),
          opts?.forceQuotaRefresh === true
        )
        if (buckets.length > 0) {
          this.cachedQuotaBuckets = buckets
        }
      }
    }

    return this.buildStatusSnapshot(resolved)
  }

  async installCli(onProgress?: (pct: number | null) => void): Promise<AntigravityDelegateStatus> {
    this.installInProgress = true
    this.lastError = null
    try {
      await installOrUpdateAntigravityCli({
        runtimesDir: this.deps.runtimeRootDir,
        fetchImpl: this.deps.fetchFn,
        onProgress: (ev) => {
          const pct =
            ev.totalBytes && ev.totalBytes > 0
              ? Math.min(100, Math.round((ev.downloadedBytes / ev.totalBytes) * 100))
              : null
          onProgress?.(pct)
        }
      })
      return await this.probe({ forceQuotaRefresh: true })
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err)
      throw err
    } finally {
      this.installInProgress = false
    }
  }

  async startLogin(): Promise<{ readonly authUrl: string | null; readonly status: AntigravityDelegateStatus }> {
    const cfg = this.deps.getConfig()
    const baseEnv = await (this.deps.resolveEnv ?? (() => resolveLoginShellEnv()))()
    const resolved = await resolveAntigravityBinaryPath({
      customBinaryPath: cfg.binaryPath,
      runtimesDir: this.deps.runtimeRootDir,
      ...(this.deps.resolveEnv ? { env: baseEnv } : {})
    })
    this.lastResolvedBinary = resolved
    if (!resolved.binaryPath) {
      throw new Error(resolved.error ?? "Google Antigravity CLI is not installed yet.")
    }
    this.activeLogin?.cancel()
    const launchEnv = buildAntigravitySubprocessEnv({
      baseEnv,
      authMode: cfg.authMode,
      profileMode: cfg.profileMode,
      profilesRootDir: this.deps.profilesRootDir,
      apiKey: this.deps.getApiKey(),
      gcpProject: cfg.gcpProject,
      gcpLocation: cfg.gcpLocation
    })
    const login = await startAntigravityOAuthLogin({
      binaryPath: resolved.binaryPath,
      launchEnv,
      openExternalUrl: this.deps.openExternalUrl,
      requireNodeOnPath: Boolean(this.deps.resolveEnv)
    })
    this.activeLogin = login
    void login
      .waitForCompletion()
      .then((res) => {
        if (res.ok) {
          this.usageAccessDenied = false
          this.quotaCache.invalidate()
        } else if (res.error) {
          this.lastError = res.error
        }
      })
      .finally(() => {
        if (this.activeLogin === login) {
          this.activeLogin = null
        }
      })
    return {
      authUrl: login.authorizeUrl,
      status: this.buildStatusSnapshot(resolved)
    }
  }

  submitLoginCode(code: string): boolean {
    if (!this.activeLogin) return false
    this.activeLogin.submitAuthCode(code)
    return true
  }

  cancelLogin(): void {
    this.activeLogin?.cancel()
    this.activeLogin = null
  }

  private snapshotRun(run: TrackedAntigravityRun): EngineSubagentSnapshot {
    return {
      id: run.id,
      parentSessionId: run.parentSessionId,
      agent: "Antigravity",
      title: run.description,
      description: run.description,
      prompt: run.prompt,
      directory: run.directory,
      status: run.status,
      startedAtMs: run.startedAtMs,
      endedAtMs: run.endedAtMs,
      toolCount: run.toolCount,
      currentAction: run.currentAction,
      waitingPermission: run.waitingPermission,
      reply: run.reply,
      errorText: run.errorText,
      runtime: ANTIGRAVITY_DELEGATE_RUNTIME_TAG,
      ...(run.worktreePath ? { worktreePath: run.worktreePath } : {})
    }
  }

  private detailRun(run: TrackedAntigravityRun): EngineSubagentDetail {
    return {
      ...this.snapshotRun(run),
      activity: [...run.activity]
    }
  }

  private emitUpdate(run: TrackedAntigravityRun): void {
    this.deps.emitEvent({
      kind: "subagent_update",
      subagent: this.snapshotRun(run)
    })
  }

  private emitActivity(run: TrackedAntigravityRun, delta: EngineSubagentActivityDelta): void {
    this.deps.emitEvent({
      kind: "subagent_activity",
      subagentId: run.id,
      delta
    })
  }

  async runTask(req: AntigravityDelegateRunRequest): Promise<AntigravityDelegateRunOutcome> {
    if (this.closed) {
      throw new Error("AntigravityDelegateManager is closed.")
    }
    const cfg = this.deps.getConfig()
    const baseEnv = await (this.deps.resolveEnv ?? (() => resolveLoginShellEnv()))()
    const resolved = await resolveAntigravityBinaryPath({
      customBinaryPath: cfg.binaryPath,
      runtimesDir: this.deps.runtimeRootDir,
      ...(this.deps.resolveEnv ? { env: baseEnv } : {})
    })
    this.lastResolvedBinary = resolved
    if (!resolved.binaryPath) {
      throw new Error(
        resolved.error ??
          "Google Antigravity CLI is not installed. Install it in Settings → Models → Antigravity."
      )
    }
    if (!resolved.minVersionMet) {
      throw new Error(
        resolved.error ??
          `Google Antigravity CLI ${resolved.detectedVersion ?? "unknown"} is incompatible (requires >= ${MIN_ANTIGRAVITY_ACP_VERSION} < 2.0.0).`
      )
    }

    // Pre-flight quota bucket check (#14406): fail fast with `quota_exhausted` before spawning ACP
    const normalizedReqModel = normalizeAcpModelSelection(req.model ?? (cfg.model || undefined))
    const requestedModelHint = (normalizedReqModel ?? "").toLowerCase()
    const nowCheckMs = Date.now()
    const exhaustedBucket = this.cachedQuotaBuckets.find((b) => {
      const groupMatch =
        requestedModelHint.length === 0 ||
        requestedModelHint.includes(b.modelGroup.toLowerCase()) ||
        b.modelGroup.toLowerCase().includes(requestedModelHint)
      const stillLocked = b.resetsAtMs === null || b.resetsAtMs > nowCheckMs
      return groupMatch && stillLocked && (b.disabled || b.remainingFraction <= 0)
    })
    if (exhaustedBucket) {
      return {
        ok: false,
        subagentId: req.sessionId?.trim() || `${ANTIGRAVITY_DELEGATE_SUBAGENT_PREFIX}quota_${randomUUID().slice(0, 8)}`,
        agySessionId: null,
        status: "failed",
        cwd: (req.cwd?.trim() || this.deps.getDefaultCwd()).trim(),
        reply: "",
        errorCode: "quota_exhausted",
        errorText: `Antigravity quota bucket "${exhaustedBucket.modelGroup}/${exhaustedBucket.bucketName}" is exhausted.`,
        ...(exhaustedBucket.resetsAtMs !== null ? { usageLimitResetAtMs: exhaustedBucket.resetsAtMs } : {})
      }
    }

    const baseCwd = (req.cwd?.trim() || this.deps.getDefaultCwd()).trim()
    let effectiveCwd = baseCwd
    let worktreePath: string | undefined

    const existingRun = req.sessionId ? this.runs.get(req.sessionId.trim()) : undefined
    if (existingRun) {
      effectiveCwd = existingRun.directory
      worktreePath = existingRun.worktreePath
    } else {
      const wantWorktree = req.worktree !== undefined ? req.worktree : cfg.worktreeByDefault
      if (wantWorktree) {
        const branch =
          typeof wantWorktree === "string" && wantWorktree.trim().length > 0
            ? wantWorktree.trim()
            : `agy/${Date.now().toString(36)}`
        const wtRes = await (this.deps.createWorktree ?? defaultCreateAgyWorktree)(baseCwd, branch)
        if (!wtRes.ok || !wtRes.path) {
          throw new Error(wtRes.error ?? "Failed to create isolated git worktree for Antigravity.")
        }
        effectiveCwd = wtRes.path
        worktreePath = wtRes.path
      }
    }

    const subagentId = existingRun?.id ?? `${ANTIGRAVITY_DELEGATE_SUBAGENT_PREFIX}${randomUUID().slice(0, 12)}`
    const conversationId = (req.conversationId?.trim() || this.deps.getActiveConversationId()).trim()
    const parentSessionId = (req.parentSessionId?.trim() || this.deps.getActiveSessionId() || conversationId).trim()
    const startedAtMs = existingRun?.startedAtMs ?? Date.now()

    const run: TrackedAntigravityRun = existingRun ?? {
      id: subagentId,
      conversationId,
      parentSessionId,
      description: req.description.trim() || "Antigravity delegate",
      prompt: req.prompt.trim(),
      directory: effectiveCwd,
      worktreePath,
      startedAtMs,
      endedAtMs: null,
      status: "running",
      agySessionId: null,
      toolCount: 0,
      currentAction: "Starting Antigravity...",
      waitingPermission: false,
      reply: "",
      errorText: "",
      outputTokens: 0,
      thoughtTokens: 0,
      contextUsedTokens: 0,
      contextWindowSize: 0,
      activity: [],
      nextActSeq: 1,
      runner: null
    }

    run.status = "running"
    run.endedAtMs = null
    run.errorText = ""
    run.reply = ""
    run.currentAction = "Running Antigravity..."
    this.runs.set(run.id, run)

    if (!existingRun) {
      this.deps.emitEvent({
        kind: "subagent_spawned",
        ticket: this.deps.nextTicket(),
        id: run.id,
        parentSessionId: run.parentSessionId,
        agent: "Antigravity",
        description: run.description,
        prompt: run.prompt,
        directory: run.directory,
        status: "running",
        ...(run.conversationId ? { conversationId: run.conversationId } : {})
      })
    } else {
      this.emitUpdate(run)
    }

    const launchEnv = buildAntigravitySubprocessEnv({
      baseEnv: req.envOverrides ? { ...baseEnv, ...req.envOverrides } : baseEnv,
      authMode: cfg.authMode,
      profileMode: cfg.profileMode,
      profilesRootDir: this.deps.profilesRootDir,
      apiKey: this.deps.getApiKey(),
      gcpProject: cfg.gcpProject,
      gcpLocation: cfg.gcpLocation
    })
    const mergedLaunchEnv = req.envOverrides
      ? { ...launchEnv.env, ...req.envOverrides }
      : launchEnv.env
    const mcpServers = cfg.shareMcpServers
      ? (this.deps.getMcpServers?.({
          repoRoot: effectiveCwd,
          parentSessionId: run.parentSessionId,
          geminiHome: mergedLaunchEnv["GEMINI_HOME"]
        }) ?? [])
      : []

    const handleStreamEvent = (ev: AcpRunnerStreamEvent) => {
      switch (ev.kind) {
        case "session_opened":
          run.agySessionId = ev.sessionId
          break
        case "tier":
          this.cachedTier = ev.tier
          break
        case "config_synced": {
          if (ev.config.models.length > 0) {
            this.cachedModels = ev.config.models
          }
          const validModes = ev.config.modes.filter(
            (m): m is AntigravityExecutionMode =>
              m === "default" || m === "accept-edits" || m === "auto" || m === "plan"
          )
          if (validModes.length > 0) {
            this.cachedModes = validModes
          }
          break
        }
        case "thought_delta":
          run.activity.push({
            id: `act_${run.nextActSeq++}`,
            kind: "thought",
            text: ev.text
          })
          this.emitActivity(run, { kind: "thought", text: ev.text })
          break
        case "text_delta":
          run.reply += ev.text
          run.activity.push({
            id: `act_${run.nextActSeq++}`,
            kind: "said",
            text: ev.text
          })
          this.emitActivity(run, { kind: "reply", text: ev.text })
          this.emitUpdate(run)
          break
        case "tool": {
          const t = ev.tool
          const modelSuffix = t.executedModel ? ` [${t.executedModel}]` : ""
          const commandLabel = `${t.toolName} ${t.argsText}${modelSuffix}`.trim()
          if (t.status === "started") {
            run.toolCount += 1
            run.currentAction = commandLabel
            this.emitActivity(run, {
              kind: "ask",
              id: t.toolCallId,
              command: commandLabel,
              filePath: ""
            })
            this.emitUpdate(run)
          } else if (t.status === "completed" || t.status === "failed" || t.status === "cancelled") {
            run.currentAction = ""
            const exitCode =
              t.exitCode !== undefined ? t.exitCode : t.status === "completed" ? 0 : 1
            const combinedOut = [t.outputText, t.diffText].filter(Boolean).join("\n")
            run.activity.push({
              id: t.toolCallId,
              kind: "command",
              command: commandLabel,
              exit: exitCode,
              output: combinedOut
            })
            this.emitActivity(run, {
              kind: "command",
              id: t.toolCallId,
              command: commandLabel,
              exit: exitCode,
              timed_out: false,
              output: combinedOut
            })
            this.emitUpdate(run)
          }
          break
        }
        case "plan": {
          const planSummary = ev.plan.entries
            .map((e) => `[${e.status}] ${e.content}`)
            .join("\n")
          if (planSummary) {
            run.activity.push({
              id: `plan_${run.nextActSeq++}`,
              kind: "thought",
              text: planSummary
            })
            this.emitActivity(run, { kind: "thought", text: planSummary })
          }
          break
        }
        case "usage":
          run.outputTokens = ev.usage.outputTokens
          run.thoughtTokens = ev.usage.thoughtTokens
          run.contextUsedTokens = ev.usage.contextUsedTokens
          run.contextWindowSize = ev.usage.contextWindowSize
          break
        case "permission_requested": {
          if (req.autoApproveConfinedWorktree === true && run.runner) {
            const safe = isSafeWorktreeConfinedApproval({
              toolOrTitle: ev.prompt.title,
              commandText: ev.prompt.command,
              filePaths: [],
              worktreeRoot: effectiveCwd,
              hasSecurityWarning: Boolean(ev.prompt.securityWarning),
              readOnlyMode: req.readOnlyConfinement === true || req.executionMode === "plan"
            })
            run.runner.replyPermission(ev.prompt.requestId, {
              approved: safe,
              always: false
            })
            break
          }
          const externalId = `${ANTIGRAVITY_DELEGATE_PERMISSION_PREFIX}${randomUUID().slice(0, 12)}`
          if (run.runner) {
            this.pendingPermissions.set(externalId, {
              externalId,
              runId: run.id,
              runnerRequestId: ev.prompt.requestId,
              runner: run.runner
            })
          }
          run.waitingPermission = true
          this.emitUpdate(run)
          const warningSuffix = ev.prompt.securityWarning ? `\nWarning: ${ev.prompt.securityWarning}` : ""
          this.deps.emitEvent({
            kind: "permission_asked",
            id: externalId,
            sessionId: run.parentSessionId,
            action: ev.prompt.title,
            resources: ev.prompt.command ? [ev.prompt.command] : [],
            message: `${ev.prompt.title}${ev.prompt.command ? `: ${ev.prompt.command}` : ""}${warningSuffix}`,
            ...(run.conversationId ? { conversationId: run.conversationId } : {}),
            ...(ev.prompt.securityWarning ? { defaultToNo: true } : {})
          })
          break
        }
        case "question_requested": {
          const externalId = `${ANTIGRAVITY_DELEGATE_PERMISSION_PREFIX}q_${randomUUID().slice(0, 12)}`
          if (run.runner) {
            this.pendingQuestions.set(externalId, {
              externalId,
              runId: run.id,
              runnerRequestId: ev.prompt.requestId,
              runner: run.runner
            })
          }
          run.waitingPermission = true
          this.emitUpdate(run)
          this.deps.emitEvent({
            kind: "question_asked",
            id: externalId,
            sessionId: run.parentSessionId,
            title: ev.prompt.title,
            fields: ev.prompt.fields.map((f) => ({ ...f })),
            ...(run.conversationId ? { conversationId: run.conversationId } : {})
          })
          break
        }
      }
    }

    const baseArgs = [
      "acp",
      "--stdio",
      "--process-per-session",
      ...(cfg.disableTelemetry !== false ? ["--disable-telemetry"] : []),
      ...(cfg.enableSandbox ? ["--sandbox"] : []),
      ...launchEnv.extraCliArgs
    ]

    const useWarmPool = this.deps.enableWarmRouterPool !== false
    const idleTtlMs = Math.max(1_000, this.deps.warmPoolIdleTtlMs ?? 5 * 60_000)
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          binaryPath: resolved.binaryPath,
          args: baseArgs,
          cwd: effectiveCwd,
          authMode: cfg.authMode,
          envKeys: Object.entries(mergedLaunchEnv)
            .filter(([, v]) => typeof v === "string")
            .sort(([a], [b]) => a.localeCompare(b)),
          unsetEnvKeys: [...launchEnv.unsetEnvKeys].sort()
        })
      )
      .digest("hex")

    // Circuit breaker: 3 crashes within 10 minutes trips fast-fail
    const CRASH_WINDOW_MS = 10 * 60_000
    const nowTs = Date.now()
    const recentCrashes = (this.crashHistoryByFingerprint.get(fingerprint) ?? []).filter(
      (ts) => nowTs - ts < CRASH_WINDOW_MS
    )
    if (recentCrashes.length > 0) {
      this.crashHistoryByFingerprint.set(fingerprint, recentCrashes)
    } else {
      this.crashHistoryByFingerprint.delete(fingerprint)
    }
    if (recentCrashes.length >= 3) {
      this.circuitBreakerTrips += 1
      run.status = "failed"
      run.endedAtMs = nowTs
      run.currentAction = ""
      run.errorText =
        "Antigravity ACP router crashed 3 times within 10 minutes; circuit breaker open."
      this.emitActivity(run, { kind: "status", status: "failed", errorText: run.errorText })
      this.emitUpdate(run)
      this.resolveIdleWaiters(run.id)
      return {
        ok: false,
        subagentId: run.id,
        agySessionId: run.agySessionId,
        status: "failed",
        cwd: run.directory,
        ...(run.worktreePath ? { worktreePath: run.worktreePath } : {}),
        reply: "",
        errorCode: "circuit_breaker_open",
        errorText: run.errorText
      }
    }

    let poolList = this.warmPool.get(fingerprint)
    if (!poolList) {
      poolList = []
      this.warmPool.set(fingerprint, poolList)
    }
    let pooledEntry = useWarmPool ? poolList.find((item) => !item.busy) : undefined
    if (pooledEntry) {
      if (pooledEntry.idleTimer !== null) {
        clearTimeout(pooledEntry.idleTimer)
        pooledEntry.idleTimer = null
      }
      pooledEntry.busy = true
      pooledEntry.currentEventListener = handleStreamEvent
      this.warmReuseCount += 1
    } else {
      const createdEntry: {
        readonly fingerprint: string
        runner: AcpAgentRunner
        busy: boolean
        currentEventListener: ((event: AcpRunnerStreamEvent) => void) | null
        idleTimer: ReturnType<typeof setTimeout> | null
      } = {
        fingerprint,
        runner: null as unknown as AcpAgentRunner,
        busy: true,
        currentEventListener: handleStreamEvent,
        idleTimer: null
      }
      const createdRunner = (this.deps.runnerFactory ?? ((o) => new AcpAgentRunner(o)))({
        binaryPath: resolved.binaryPath,
        args: baseArgs,
        enableSandbox: cfg.enableSandbox,
        disableTelemetry: cfg.disableTelemetry,
        authMode: cfg.authMode,
        cwd: effectiveCwd,
        additionalDirectories: req.additionalDirectories,
        env: mergedLaunchEnv,
        unsetEnvKeys: launchEnv.unsetEnvKeys,
        mcpServers,
        ...(req.systemPromptAppend ? { systemPromptAppend: req.systemPromptAppend } : {}),
        capabilityOverrides: { httpMcp: true },
        continuesAfterTurn: true,
        runtimeRootDir: this.deps.runtimeRootDir,
        configCache: this.configCache,
        onEvent: (ev) => createdEntry.currentEventListener?.(ev)
      })
      createdEntry.runner = createdRunner
      pooledEntry = createdEntry
      if (useWarmPool) {
        poolList.push(pooledEntry)
      }
    }

    const runner = pooledEntry.runner
    run.runner = runner

    const evictPooledEntry = async () => {
      if (pooledEntry?.idleTimer) {
        clearTimeout(pooledEntry.idleTimer)
        pooledEntry.idleTimer = null
      }
      const list = this.warmPool.get(fingerprint)
      if (list && pooledEntry) {
        const idx = list.indexOf(pooledEntry)
        if (idx >= 0) list.splice(idx, 1)
        if (list.length === 0) this.warmPool.delete(fingerprint)
      }
      await runner.close().catch(() => undefined)
    }

    const readStatus = (): EngineSubagentStatus => run.status
    let usageLimitResetAtMs: number | undefined
    let runnerHealthyForPool = false
    try {
      const turnRes = await runner.runTurn({
        prompt: req.prompt.trim(),
        resumeSessionId: existingRun?.agySessionId ?? undefined,
        model: normalizedReqModel,
        effort: req.effort ?? (cfg.effort || undefined),
        executionMode: req.executionMode ?? cfg.executionMode,
        attachments: (req.attachmentPaths ?? []).map((p) => ({ path: p })),
        ...(req.additionalDirectories ? { additionalDirectories: req.additionalDirectories } : {}),
        ...(mcpServers.length > 0 ? { mcpServers } : {}),
        ...(req.systemPromptAppend ? { systemPromptAppend: req.systemPromptAppend } : {})
      })
      runnerHealthyForPool = true
      this.usageAccessDenied = false
      run.agySessionId = turnRes.sessionId
      if (!run.reply && turnRes.reply) {
        run.reply = turnRes.reply
      }
      if (turnRes.usageLimit) {
        usageLimitResetAtMs = turnRes.usageLimit.resetAtMs
        if (cfg.autoResumeAfterUsageLimit && usageLimitResetAtMs) {
          this.autoResume.schedule({
            sessionKey: run.id,
            resetsAtMs: usageLimitResetAtMs,
            onResume: async (resumePrompt) => {
              await this.runTask({
                ...req,
                sessionId: run.id,
                prompt: resumePrompt
              })
            }
          })
        }
      }
      if (readStatus() === "running") {
        run.status = "completed"
        run.endedAtMs = Date.now()
        run.currentAction = ""
        run.waitingPermission = false
        this.clearPendingInteractionsForRun(run.id)
        this.emitActivity(run, { kind: "status", status: "completed" })
        this.emitUpdate(run)
      }
    } catch (err) {
      if (isAntigravityQuotaAccessDeniedError(err)) {
        this.usageAccessDenied = true
        this.cachedQuotaBuckets = []
        this.quotaCache.clear()
      }
      const msg = normalizeAntigravityRuntimeError(err, "Google Antigravity")
      if (readStatus() !== "stopped") {
        run.status = "failed"
        run.errorText = msg
        const list = this.crashHistoryByFingerprint.get(fingerprint) ?? []
        list.push(Date.now())
        this.crashHistoryByFingerprint.set(fingerprint, list)
      }
      run.endedAtMs = Date.now()
      run.currentAction = ""
      run.waitingPermission = false
      this.clearPendingInteractionsForRun(run.id)
      this.emitActivity(run, {
        kind: "status",
        status: run.status,
        ...(run.errorText ? { errorText: run.errorText } : {})
      })
      this.emitUpdate(run)
    } finally {
      pooledEntry.currentEventListener = null
      run.runner = null
      if (useWarmPool && runnerHealthyForPool && !this.closed && readStatus() !== "stopped") {
        pooledEntry.busy = false
        const timer = setTimeout(() => {
          void evictPooledEntry()
        }, idleTtlMs)
        timer.unref?.()
        pooledEntry.idleTimer = timer
      } else {
        await evictPooledEntry()
      }
      this.resolveIdleWaiters(run.id)
    }

    const cur = readStatus()
    const finalStatus: "completed" | "failed" | "stopped" =
      cur === "failed" ? "failed" : cur === "stopped" ? "stopped" : "completed"

    const outcome: AntigravityDelegateRunOutcome = {
      ok: finalStatus === "completed",
      subagentId: run.id,
      agySessionId: run.agySessionId,
      status: finalStatus,
      cwd: run.directory,
      ...(run.worktreePath ? { worktreePath: run.worktreePath } : {}),
      reply: run.reply.trim(),
      ...(run.errorText ? { errorText: run.errorText } : {}),
      outputTokens: run.outputTokens,
      thoughtTokens: run.thoughtTokens,
      contextUsedTokens: run.contextUsedTokens,
      contextWindowSize: run.contextWindowSize,
      ...(usageLimitResetAtMs !== undefined ? { usageLimitResetAtMs } : {})
    }

    this.deps.onRunCompleted?.(outcome, req)
    return outcome
  }

  async steerRun(subagentId: string, text: string): Promise<boolean> {
    const run = this.runs.get(subagentId.trim())
    if (!run?.runner || run.status !== "running") return false
    await run.runner.steer(text)
    return true
  }

  listForConversation(conversationId: string): ReadonlyArray<EngineSubagentDetail> {
    const clean = conversationId.trim()
    const items: Array<EngineSubagentDetail> = []
    for (const run of this.runs.values()) {
      if (!clean || run.conversationId === clean) {
        items.push(this.detailRun(run))
      }
    }
    items.sort((a, b) => a.startedAtMs - b.startedAtMs)
    return items
  }

  getDetail(subagentId: string): EngineSubagentDetail | null {
    const run = this.runs.get(subagentId.trim())
    return run ? this.detailRun(run) : null
  }

  async stop(subagentId: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const run = this.runs.get(subagentId.trim())
    if (!run) return { ok: false, error: `Unknown Antigravity delegate subagent: ${subagentId}` }
    this.autoResume.cancel(run.id)
    run.status = "stopped"
    run.endedAtMs = Date.now()
    run.currentAction = ""
    run.waitingPermission = false
    this.clearPendingInteractionsForRun(run.id)
    await run.runner?.cancel().catch(() => undefined)
    await run.runner?.close().catch(() => undefined)
    this.emitActivity(run, { kind: "status", status: "stopped" })
    this.emitUpdate(run)
    return { ok: true }
  }

  async sendMessage(
    subagentId: string,
    text: string
  ): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const run = this.runs.get(subagentId.trim())
    if (!run) return { ok: false, error: `Unknown Antigravity delegate subagent: ${subagentId}` }
    const cleanText = text.trim()
    if (!cleanText) return { ok: false, error: "Message is required." }
    if (run.status === "running" && run.runner) {
      await run.runner.steer(cleanText)
      return { ok: true }
    }
    void this.runTask({
      conversationId: run.conversationId,
      parentSessionId: run.parentSessionId,
      description: run.description,
      prompt: cleanText,
      cwd: run.directory,
      sessionId: run.id
    }).catch((err: unknown) => {
      this.deps.log?.(
        "error",
        `Antigravity delegate resume failed (${run.id}): ${err instanceof Error ? err.message : String(err)}`
      )
    })
    return { ok: true }
  }

  replyPermission(
    requestId: string,
    decision: "once" | "always" | "reject",
    _sessionId?: string,
    _message?: string
  ): boolean {
    const entry = this.pendingPermissions.get(requestId.trim())
    if (!entry) return false
    this.pendingPermissions.delete(entry.externalId)
    const run = this.runs.get(entry.runId)
    if (run) {
      run.waitingPermission = false
      this.emitUpdate(run)
    }
    return entry.runner.replyPermission(entry.runnerRequestId, {
      approved: decision !== "reject",
      always: decision === "always"
    })
  }

  replyQuestion(
    requestId: string,
    answer:
      | {
          readonly approved: boolean
          readonly selectedOption?: string | undefined
          readonly freeText?: string | undefined
          readonly answersByField?: Readonly<Record<string, unknown>> | undefined
        }
      | Record<string, string | ReadonlyArray<string>>,
    _sessionId?: string
  ): boolean {
    const entry = this.pendingQuestions.get(requestId.trim())
    if (!entry) return false
    this.pendingQuestions.delete(entry.externalId)
    const run = this.runs.get(entry.runId)
    if (run) {
      run.waitingPermission = false
      this.emitUpdate(run)
    }
    const normalized: {
      readonly approved: boolean
      readonly selectedOption?: string | undefined
      readonly freeText?: string | undefined
      readonly answersByField?: Readonly<Record<string, unknown>> | undefined
    } =
      typeof (answer as { readonly approved?: unknown }).approved === "boolean"
        ? (answer as {
            readonly approved: boolean
            readonly selectedOption?: string | undefined
            readonly freeText?: string | undefined
            readonly answersByField?: Readonly<Record<string, unknown>> | undefined
          })
        : (() => {
            const rec = answer as Record<string, string | ReadonlyArray<string>>
            const vals = Object.values(rec)
            const first = vals[0]
            const selected =
              typeof first === "string"
                ? first
                : Array.isArray(first) && typeof first[0] === "string"
                  ? first[0]
                  : undefined
            return {
              approved: true,
              ...(selected ? { selectedOption: selected } : {}),
              answersByField: rec
            }
          })()
    return entry.runner.replyQuestion(entry.runnerRequestId, normalized)
  }

  async close(): Promise<void> {
    this.closed = true
    this.cancelLogin()
    this.autoResume.disposeAll()
    const runningIds = [...this.runs.values()]
      .filter((r) => r.status === "running")
      .map((r) => r.id)
    await Promise.allSettled(runningIds.map((id) => this.stop(id)))
    const warmClosing: Array<Promise<unknown>> = []
    for (const list of this.warmPool.values()) {
      for (const item of list) {
        if (item.idleTimer) clearTimeout(item.idleTimer)
        warmClosing.push(item.runner.close().catch(() => undefined))
      }
    }
    this.warmPool.clear()
    await Promise.allSettled(warmClosing)
  }
}
