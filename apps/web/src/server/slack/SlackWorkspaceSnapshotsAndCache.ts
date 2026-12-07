import { createHash, randomUUID } from "node:crypto"

export const DEFAULT_SANDBOX_KEEPALIVE_MS = 900_000 // 15 minutes
export const DEFAULT_FLOATING_SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
export const DEFAULT_MAX_TURN_COST_USD = 100
export const DEFAULT_MAX_TOOL_CALLS_PER_TURN = 1_000
export const MIN_PROMPT_CACHE_PREFIX_TOKENS = 50_000
export const MIN_WARMUP_GAP_SAMPLES = 20

export interface PluginRuntimeDepDeclaration {
  readonly pluginName: string
  readonly systemDependencies?: ReadonlyArray<string> | undefined
  readonly npmDependencies?: ReadonlyArray<{ readonly package: string; readonly version: string }> | undefined
  readonly postinstallCommands?: ReadonlyArray<string> | undefined
}

export interface WorkspaceRecipeRepo {
  readonly provider: "github" | "gitlab"
  readonly identifier: string // e.g. "openagentsinc/openagents"
  readonly checkoutDir?: string | undefined
  readonly agentsMdContent?: string | undefined
}

export interface RepositoryWorkspaceRecipe {
  readonly workspaceId: string
  readonly teamId: string
  readonly name: string
  readonly repositories: ReadonlyArray<WorkspaceRecipeRepo>
  readonly setupScript: string
  readonly vcpus: number // 2 GB RAM per vCPU
  readonly snapshotId?: string | undefined
  readonly profileHash?: string | undefined
  readonly generatedAtMs?: number | undefined
  readonly buildDurationMs?: number | undefined
  readonly sizeBytes?: number | undefined
  readonly credentialsDetachedBeforeCapture: boolean
  readonly updatedAtMs: number
}

export interface SandboxSnapshotResolution {
  readonly snapshotId: string
  readonly runtime: "node24"
  readonly profileHash: string
  readonly resolveOutcome: "cache_hit" | "rebuilt"
  readonly cacheHit: boolean
  readonly rebuildReason?: "cache_miss" | "floating_stale" | "epoch_changed" | undefined
  readonly dependencyCount: number
  readonly hasFloatingDependencies: boolean
  readonly credentialsDetachedBeforeCapture: true
  readonly createdAtMs: number
}

export interface ChannelSplitRouteBinding {
  readonly channelId: string
  readonly inferenceTarget: {
    readonly kind: "local_loopback" | "tailnet_direct" | "tailnet_https" | "cloud"
    readonly hostLabel: string
    readonly endpointUrl?: string | undefined
    readonly modelId: string
  }
  readonly executionTarget: {
    readonly kind: "cloud_snapshot" | "enrolled_host" | "local_docker"
    readonly workspaceId?: string | undefined
    readonly hostId?: string | undefined
    readonly vcpus: number
  }
}

const isFloatingVersion = (version: string): boolean => {
  const v = version.trim()
  return (
    v === "latest" ||
    v === "*" ||
    v.startsWith("^") ||
    v.startsWith("~") ||
    v.startsWith(">")
  )
}

export const resolveSandboxSnapshotProfile = (opts: {
  readonly plugins: ReadonlyArray<PluginRuntimeDepDeclaration>
  readonly workspaceRecipe?: Pick<RepositoryWorkspaceRecipe, "repositories" | "setupScript"> | undefined
  readonly rebuildEpoch?: string | undefined
}): {
  readonly profileHash: string
  readonly systemDeps: ReadonlyArray<string>
  readonly npmDeps: ReadonlyArray<{ readonly package: string; readonly version: string }>
  readonly postinstall: ReadonlyArray<string>
  readonly hasFloatingDependencies: boolean
} => {
  const sysSet = new Set<string>(["docker", "docker-compose", "ensure-docker", "git", "jq", "ripgrep"])
  const npmByPkg = new Map<string, { version: string; pluginName: string }>()
  const postSet = new Set<string>()
  let hasFloating = false

  for (const p of opts.plugins) {
    for (const sys of p.systemDependencies ?? []) {
      sysSet.add(sys.trim())
    }
    for (const npm of p.npmDependencies ?? []) {
      const pkg = npm.package.trim()
      const ver = npm.version.trim()
      const existing = npmByPkg.get(pkg)
      if (existing && existing.version !== ver) {
        throw new Error(
          `Conflicting npm runtime dependency versions for "${pkg}": "${existing.version}" (${existing.pluginName}) vs "${ver}" (${p.pluginName}).`
        )
      }
      npmByPkg.set(pkg, { version: ver, pluginName: p.pluginName })
      if (isFloatingVersion(ver)) hasFloating = true
    }
    for (const cmd of p.postinstallCommands ?? []) {
      postSet.add(cmd.trim())
    }
  }

  const systemDeps = [...sysSet].sort()
  const npmDeps = [...npmByPkg.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([pkg, info]) => ({ package: pkg, version: info.version }))
  const postinstall = [...postSet]

  // Note: Workspace name and vCPUs are intentionally excluded from profileHash so renames/vCPU edits preserve snapshots!
  const canonicalPayload = {
    runtime: "node24",
    systemDeps,
    npmDeps,
    postinstall,
    repositories: (opts.workspaceRecipe?.repositories ?? []).map((r) => ({
      provider: r.provider,
      identifier: r.identifier.trim().toLowerCase(),
      checkoutDir: r.checkoutDir ?? ""
    })),
    setupScript: opts.workspaceRecipe?.setupScript ?? "",
    rebuildEpoch: opts.rebuildEpoch ?? ""
  }

  const profileHash = createHash("sha256")
    .update(JSON.stringify(canonicalPayload), "utf8")
    .digest("hex")
    .slice(0, 16)

  return {
    profileHash,
    systemDeps,
    npmDeps,
    postinstall,
    hasFloatingDependencies: hasFloating
  }
}

export type TurnExecutionBudgetDecision =
  | { readonly action: "allow" }
  | { readonly action: "block_and_wrapup"; readonly reason: string; readonly wrapupPrompt: string }
  | { readonly action: "fail_execution_limit"; readonly error: string }

export const evaluateTurnExecutionBudget = (opts: {
  readonly spentUsdMicros: number
  readonly toolCallCount: number
  readonly maxTurnCostUsd?: number | undefined
  readonly maxToolCallsPerTurn?: number | undefined
  readonly alreadySentWrapupPrompt: boolean
}): TurnExecutionBudgetDecision => {
  const maxCostMicros = (opts.maxTurnCostUsd ?? DEFAULT_MAX_TURN_COST_USD) * 1_000_000
  const maxCalls = opts.maxToolCallsPerTurn ?? DEFAULT_MAX_TOOL_CALLS_PER_TURN
  const overCost = opts.spentUsdMicros >= maxCostMicros
  const overCalls = opts.toolCallCount >= maxCalls

  if (!overCost && !overCalls) {
    return { action: "allow" }
  }
  const hitLabel = overCost
    ? `turn model spend limit ($${opts.maxTurnCostUsd ?? DEFAULT_MAX_TURN_COST_USD})`
    : `turn tool-call limit (${maxCalls} calls)`

  if (!opts.alreadySentWrapupPrompt) {
    return {
      action: "block_and_wrapup",
      reason: hitLabel,
      wrapupPrompt: `Execution reached the ${hitLabel}. Do not call any more tools; reply concisely with what finished and what remains.`
    }
  }
  return {
    action: "fail_execution_limit",
    error: `Turn terminated: model attempted additional tool calls after reaching ${hitLabel}.`
  }
}

export type ReplyGapStratumKey =
  | "human:turn_1"
  | "human:turn_2_3"
  | "human:turn_4_plus"
  | "event:turn_1"
  | "event:turn_2_3"
  | "event:turn_4_plus"
  | "tool_wait"

export const classifyReplyGapStratum = (opts: {
  readonly isHumanStarted: boolean
  readonly turnNumber: number
  readonly isToolWait?: boolean | undefined
}): ReplyGapStratumKey => {
  if (opts.isToolWait) return "tool_wait"
  const prefix = opts.isHumanStarted ? "human" : "event"
  if (opts.turnNumber <= 1) return `${prefix}:turn_1`
  if (opts.turnNumber <= 3) return `${prefix}:turn_2_3`
  return `${prefix}:turn_4_plus`
}

export const resolveModelPromptCacheTtlMs = (modelId: string): number | null => {
  const lower = modelId.trim().toLowerCase()
  if (lower.startsWith("anthropic/") || lower.startsWith("alibaba/")) {
    return 5 * 60 * 1000
  }
  if (lower.startsWith("openai/")) {
    return 30 * 60 * 1000
  }
  return null
}

export interface IdleCompactionChoice {
  readonly choice: "warm" | "compact" | "stop"
  readonly warmCostMicroUsd: number
  readonly compactCostMicroUsd: number
  readonly stopCostMicroUsd: number
  readonly replyProbability: number
}

/**
 * At >= 85% compaction threshold on an idle conversation with a ready background summary,
 * computes exact expected micro-USD cost of `warm`, `compact`, and `stop` and selects the cheapest.
 */
export const selectIdleCompactionAction = (opts: {
  readonly prefixTokens: number
  readonly compactedPrefixTokens: number
  readonly compactionThresholdTokens: number
  readonly hasReadyBackgroundSummary: boolean
  readonly replyProbability: number
  readonly cacheReadMicroUsdPer1k: number
  readonly cacheWriteMicroUsdPer1k: number
}): IdleCompactionChoice => {
  const p = Math.min(Math.max(opts.replyProbability, 0), 1)
  const fullK = opts.prefixTokens / 1000
  const compK = opts.compactedPrefixTokens / 1000

  // Option 1 (warm): pay 1 cache read now + if user returns, pay 1 cache read of full prefix
  const warmCostMicroUsd = Math.round(
    fullK * opts.cacheReadMicroUsdPer1k + p * fullK * opts.cacheReadMicroUsdPer1k
  )

  // Option 3 (stop): pay 0 now + if user returns after expiry, rewrite full prefix to cache
  const stopCostMicroUsd = Math.round(p * fullK * opts.cacheWriteMicroUsdPer1k)

  // Option 2 (compact): swap summary in & stop warming -> 0 now + if user returns, write compacted prefix once
  const compactCostMicroUsd = Math.round(p * compK * opts.cacheWriteMicroUsdPer1k)

  const atOrAboveCompactionMark = opts.prefixTokens >= opts.compactionThresholdTokens * 0.85

  if (!atOrAboveCompactionMark || !opts.hasReadyBackgroundSummary) {
    return {
      choice: warmCostMicroUsd < stopCostMicroUsd ? "warm" : "stop",
      warmCostMicroUsd,
      compactCostMicroUsd,
      stopCostMicroUsd,
      replyProbability: p
    }
  }

  if (warmCostMicroUsd <= compactCostMicroUsd && warmCostMicroUsd <= stopCostMicroUsd) {
    return {
      choice: "warm",
      warmCostMicroUsd,
      compactCostMicroUsd,
      stopCostMicroUsd,
      replyProbability: p
    }
  }
  if (compactCostMicroUsd <= stopCostMicroUsd) {
    return {
      choice: "compact",
      warmCostMicroUsd,
      compactCostMicroUsd,
      stopCostMicroUsd,
      replyProbability: p
    }
  }
  return {
    choice: "stop",
    warmCostMicroUsd,
    compactCostMicroUsd,
    stopCostMicroUsd,
    replyProbability: p
  }
}

export interface SlackWorkspaceSnapshotsAndCacheService {
  readonly createOrReuseSnapshot: (opts: {
    readonly plugins: ReadonlyArray<PluginRuntimeDepDeclaration>
    readonly workspaceRecipe?: Pick<RepositoryWorkspaceRecipe, "repositories" | "setupScript"> | undefined
    readonly rebuildEpoch?: string | undefined
    readonly floatingMaxAgeMs?: number | undefined
    readonly nowMs?: number | undefined
  }) => SandboxSnapshotResolution
  readonly upsertWorkspaceRecipe: (opts: {
    readonly teamId: string
    readonly workspaceId?: string | undefined
    readonly name: string
    readonly repositories: ReadonlyArray<WorkspaceRecipeRepo>
    readonly setupScript: string
    readonly vcpus?: number | undefined
    readonly plugins?: ReadonlyArray<PluginRuntimeDepDeclaration> | undefined
    readonly nowMs?: number | undefined
  }) => RepositoryWorkspaceRecipe
  readonly listWorkspaceRecipes: (teamId: string) => ReadonlyArray<RepositoryWorkspaceRecipe>
  readonly acquireSandboxKeepalive: (
    sessionId: string,
    keepaliveMs?: number,
    nowMs?: number
  ) => { readonly alive: boolean; readonly expiresAtMs: number }
  readonly stopSandboxSession: (sessionId: string) => void
  readonly setChannelSplitBinding: (teamId: string, binding: ChannelSplitRouteBinding) => void
  readonly getChannelSplitBinding: (teamId: string, channelId: string) => ChannelSplitRouteBinding | undefined
  readonly recordReplyGapSample: (opts: {
    readonly stratum: ReplyGapStratumKey
    readonly gapMs: number | null // null = no reply within horizon
    readonly hasActiveChildAgents?: boolean | undefined
  }) => void
  readonly recordProviderWarmupOutcome: (opts: {
    readonly provider: string
    readonly hit: boolean
    readonly retryableOverload?: boolean | undefined
    readonly nowMs?: number | undefined
  }) => { readonly breakerTripped: boolean; readonly disabledUntilMs?: number | undefined }
  readonly shouldSchedulePromptCacheWarmup: (opts: {
    readonly modelId: string
    readonly stratum: ReplyGapStratumKey
    readonly prefixTokens: number
    readonly usesThinkingBudget: boolean
    readonly cacheReadMicroUsdPer1k: number
    readonly cacheWriteMicroUsdPer1k: number
    readonly nowMs?: number | undefined
  }) => {
    readonly shouldWarm: boolean
    readonly reason: string
    readonly replyProbability: number
    readonly savedDailyMicroUsdEstimate: number
  }
  readonly getCacheHealthSummary: () => {
    readonly totalSavedMicroUsd: number
    readonly disabledProviders: ReadonlyArray<{ readonly provider: string; readonly disabledUntilMs: number }>
  }
}

export const makeSlackWorkspaceSnapshotsAndCacheService =
  (): SlackWorkspaceSnapshotsAndCacheService => {
    const snapshotRegistry = new Map<string, SandboxSnapshotResolution>()
    const workspaces = new Map<string, RepositoryWorkspaceRecipe>()
    const sandboxLeases = new Map<string, { stopped: boolean; expiresAtMs: number }>()
    const splitBindings = new Map<string, ChannelSplitRouteBinding>()

    const gapSamples = new Map<ReplyGapStratumKey, Array<number | null>>()
    const providerWarmupHistory = new Map<string, Array<boolean>>()
    const providerBreakerUntil = new Map<string, number>()
    let totalSavedMicroUsd = 0

    const createOrReuseSnapshot: SlackWorkspaceSnapshotsAndCacheService["createOrReuseSnapshot"] = (
      opts
    ) => {
      const now = opts.nowMs ?? Date.now()
      const maxFloatingAge = opts.floatingMaxAgeMs ?? DEFAULT_FLOATING_SNAPSHOT_MAX_AGE_MS
      const resolved = resolveSandboxSnapshotProfile({
        plugins: opts.plugins,
        workspaceRecipe: opts.workspaceRecipe,
        rebuildEpoch: opts.rebuildEpoch
      })
      const depCount = resolved.systemDeps.length + resolved.npmDeps.length
      const cached = snapshotRegistry.get(resolved.profileHash)

      if (cached) {
        const floatingStale =
          cached.hasFloatingDependencies && now - cached.createdAtMs > maxFloatingAge
        if (!floatingStale) {
          return {
            ...cached,
            resolveOutcome: "cache_hit",
            cacheHit: true,
            rebuildReason: undefined
          }
        }
        const rebuilt: SandboxSnapshotResolution = {
          snapshotId: `snap_${randomUUID().slice(0, 12)}`,
          runtime: "node24",
          profileHash: resolved.profileHash,
          resolveOutcome: "rebuilt",
          cacheHit: false,
          rebuildReason: "floating_stale",
          dependencyCount: depCount,
          hasFloatingDependencies: resolved.hasFloatingDependencies,
          credentialsDetachedBeforeCapture: true,
          createdAtMs: now
        }
        snapshotRegistry.set(resolved.profileHash, rebuilt)
        return rebuilt
      }

      const created: SandboxSnapshotResolution = {
        snapshotId: `snap_${randomUUID().slice(0, 12)}`,
        runtime: "node24",
        profileHash: resolved.profileHash,
        resolveOutcome: "rebuilt",
        cacheHit: false,
        rebuildReason: opts.rebuildEpoch ? "epoch_changed" : "cache_miss",
        dependencyCount: depCount,
        hasFloatingDependencies: resolved.hasFloatingDependencies,
        credentialsDetachedBeforeCapture: true,
        createdAtMs: now
      }
      snapshotRegistry.set(resolved.profileHash, created)
      return created
    }

    const upsertWorkspaceRecipe: SlackWorkspaceSnapshotsAndCacheService["upsertWorkspaceRecipe"] = (
      opts
    ) => {
      const now = opts.nowMs ?? Date.now()
      const wsId = opts.workspaceId ?? `wsr_${randomUUID().slice(0, 12)}`
      const prev = workspaces.get(wsId)
      const vcpus = opts.vcpus ?? prev?.vcpus ?? 4

      const profile = resolveSandboxSnapshotProfile({
        plugins: opts.plugins ?? [],
        workspaceRecipe: {
          repositories: opts.repositories,
          setupScript: opts.setupScript
        }
      })

      // Preserve existing snapshot metadata when only name or vcpus changed!
      const sameProfile = prev !== undefined && prev.profileHash === profile.profileHash
      const snap = sameProfile
        ? undefined
        : createOrReuseSnapshot({
            plugins: opts.plugins ?? [],
            workspaceRecipe: {
              repositories: opts.repositories,
              setupScript: opts.setupScript
            },
            nowMs: now
          })

      const rec: RepositoryWorkspaceRecipe = {
        workspaceId: wsId,
        teamId: opts.teamId,
        name: opts.name.trim(),
        repositories: opts.repositories,
        setupScript: opts.setupScript,
        vcpus,
        snapshotId: sameProfile ? prev.snapshotId : snap?.snapshotId,
        profileHash: profile.profileHash,
        generatedAtMs: sameProfile ? prev.generatedAtMs : now,
        buildDurationMs: sameProfile ? prev.buildDurationMs : 1250,
        sizeBytes: sameProfile ? prev.sizeBytes : 512 * 1024 * 1024,
        credentialsDetachedBeforeCapture: true,
        updatedAtMs: now
      }
      workspaces.set(wsId, rec)
      return rec
    }

    const listWorkspaceRecipes: SlackWorkspaceSnapshotsAndCacheService["listWorkspaceRecipes"] = (
      teamId
    ) =>
      [...workspaces.values()]
        .filter((w) => w.teamId === teamId)
        .sort((a, b) => a.name.localeCompare(b.name))

    const acquireSandboxKeepalive: SlackWorkspaceSnapshotsAndCacheService["acquireSandboxKeepalive"] =
      (sessionId, keepaliveMs = DEFAULT_SANDBOX_KEEPALIVE_MS, nowMs = Date.now()) => {
        const cur = sandboxLeases.get(sessionId)
        if (cur && (cur.stopped || cur.expiresAtMs <= nowMs)) {
          return { alive: false, expiresAtMs: cur.expiresAtMs }
        }
        const expiresAtMs = nowMs + keepaliveMs
        sandboxLeases.set(sessionId, { stopped: false, expiresAtMs })
        return { alive: true, expiresAtMs }
      }

    const stopSandboxSession: SlackWorkspaceSnapshotsAndCacheService["stopSandboxSession"] = (
      sessionId
    ) => {
      const cur = sandboxLeases.get(sessionId)
      sandboxLeases.set(sessionId, { stopped: true, expiresAtMs: cur?.expiresAtMs ?? Date.now() })
    }

    const setChannelSplitBinding: SlackWorkspaceSnapshotsAndCacheService["setChannelSplitBinding"] =
      (teamId, binding) => {
        splitBindings.set(`${teamId}:${binding.channelId}`, binding)
      }

    const getChannelSplitBinding: SlackWorkspaceSnapshotsAndCacheService["getChannelSplitBinding"] =
      (teamId, channelId) => splitBindings.get(`${teamId}:${channelId}`)

    const recordReplyGapSample: SlackWorkspaceSnapshotsAndCacheService["recordReplyGapSample"] = (
      opts
    ) => {
      const horizonMs = opts.hasActiveChildAgents ? 110 * 60 * 1000 : 55 * 60 * 1000
      if (opts.stratum === "tool_wait" && opts.gapMs !== null && opts.gapMs < 2 * 60 * 1000) {
        return
      }
      const normalized =
        opts.gapMs !== null && opts.gapMs <= horizonMs ? opts.gapMs : null
      const arr = gapSamples.get(opts.stratum) ?? []
      arr.push(normalized)
      if (arr.length > 500) arr.shift()
      gapSamples.set(opts.stratum, arr)
    }

    const recordProviderWarmupOutcome: SlackWorkspaceSnapshotsAndCacheService["recordProviderWarmupOutcome"] =
      (opts) => {
        const now = opts.nowMs ?? Date.now()
        const provider = opts.provider.trim().toLowerCase()
        if (opts.retryableOverload) {
          return { breakerTripped: false }
        }
        const hist = providerWarmupHistory.get(provider) ?? []
        hist.push(opts.hit)
        if (hist.length > 20) hist.shift()
        providerWarmupHistory.set(provider, hist)

        if (hist.length === 20) {
          const misses = hist.filter((h) => !h).length
          if (misses >= 10) {
            const until = now + 24 * 60 * 60 * 1000
            providerBreakerUntil.set(provider, until)
            return { breakerTripped: true, disabledUntilMs: until }
          }
        }
        return { breakerTripped: false }
      }

    const shouldSchedulePromptCacheWarmup: SlackWorkspaceSnapshotsAndCacheService["shouldSchedulePromptCacheWarmup"] =
      (opts) => {
        const now = opts.nowMs ?? Date.now()
        const ttlMs = resolveModelPromptCacheTtlMs(opts.modelId)
        if (ttlMs === null) {
          return { shouldWarm: false, reason: "unsupported_model_cache_ttl", replyProbability: 0, savedDailyMicroUsdEstimate: 0 }
        }
        if (opts.usesThinkingBudget) {
          return { shouldWarm: false, reason: "thinking_budget_enabled", replyProbability: 0, savedDailyMicroUsdEstimate: 0 }
        }
        if (opts.prefixTokens < MIN_PROMPT_CACHE_PREFIX_TOKENS) {
          return { shouldWarm: false, reason: "prefix_below_50k_tokens", replyProbability: 0, savedDailyMicroUsdEstimate: 0 }
        }
        if (opts.cacheWriteMicroUsdPer1k <= opts.cacheReadMicroUsdPer1k) {
          return { shouldWarm: false, reason: "cache_write_not_more_expensive_than_read", replyProbability: 0, savedDailyMicroUsdEstimate: 0 }
        }
        const provider = opts.modelId.split("/")[0]?.toLowerCase() ?? ""
        const breakerUntil = providerBreakerUntil.get(provider)
        if (breakerUntil !== undefined && breakerUntil > now) {
          return { shouldWarm: false, reason: "provider_circuit_breaker_open", replyProbability: 0, savedDailyMicroUsdEstimate: 0 }
        }

        const samples = gapSamples.get(opts.stratum) ?? []
        if (samples.length < MIN_WARMUP_GAP_SAMPLES) {
          return { shouldWarm: false, reason: "insufficient_empirical_samples", replyProbability: 0, savedDailyMicroUsdEstimate: 0 }
        }

        const repliedCount = samples.filter((g) => g !== null).length
        const pReply = repliedCount / samples.length
        const kTokens = opts.prefixTokens / 1000
        const warmReadCost = kTokens * opts.cacheReadMicroUsdPer1k
        const expectedRewriteSavings =
          pReply * kTokens * (opts.cacheWriteMicroUsdPer1k - opts.cacheReadMicroUsdPer1k)

        if (expectedRewriteSavings > warmReadCost) {
          const netSaved = Math.round(expectedRewriteSavings - warmReadCost)
          totalSavedMicroUsd += netSaved
          return {
            shouldWarm: true,
            reason: "positive_expected_cache_savings",
            replyProbability: pReply,
            savedDailyMicroUsdEstimate: netSaved
          }
        }
        return {
          shouldWarm: false,
          reason: "negative_expected_cache_savings",
          replyProbability: pReply,
          savedDailyMicroUsdEstimate: 0
        }
      }

    const getCacheHealthSummary: SlackWorkspaceSnapshotsAndCacheService["getCacheHealthSummary"] =
      () => ({
        totalSavedMicroUsd,
        disabledProviders: [...providerBreakerUntil.entries()].map(([provider, disabledUntilMs]) => ({
          provider,
          disabledUntilMs
        }))
      })

    return {
      createOrReuseSnapshot,
      upsertWorkspaceRecipe,
      listWorkspaceRecipes,
      acquireSandboxKeepalive,
      stopSandboxSession,
      setChannelSplitBinding,
      getChannelSplitBinding,
      recordReplyGapSample,
      recordProviderWarmupOutcome,
      shouldSchedulePromptCacheWarmup,
      getCacheHealthSummary
    }
  }
