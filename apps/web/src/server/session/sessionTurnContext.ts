import { Duration, Effect, Redacted } from "effect"
import type { StartTurnRequest } from "@openagentsinc/shared/api.ts"
import {
  resolveActiveEnvironment,
  type EnvironmentRepo,
  type EnvironmentScopeProject,
  type EnvironmentScopeTeam
} from "@openagentsinc/shared/environments.ts"
import type {
  GoalSpec,
  GoalVerificationReport
} from "@openagentsinc/shared/goal-verification.ts"
import { rankMemoryFacts, type MemoryScopeTarget } from "@openagentsinc/shared/memory-ledger.ts"
import { filterLiveMountedConnectors } from "@openagentsinc/shared/project-connectors.ts"
import { MANAGED_PROVIDER_ACCOUNT_ID } from "@openagentsinc/shared/provider-accounts.ts"
import type { ProviderHarness } from "@openagentsinc/shared/provider-adapter-core.ts"
import type {
  PinnedMemoryConflictInput,
  PinnedMemoryContextInput,
  PinnedMemoryFactInput,
  WorkerEvent
} from "@openagentsinc/shared/wire.ts"
import type { GatewayToolDescriptor } from "../../mcp/Gateway.ts"
import { handleProjectWorkerEvent } from "../ProjectLifecycle.ts"
import type { ProviderAccountError } from "../ProviderAccountService.ts"
import { serializeResolvedCredentialsForExecution } from "../routes/providerExecutionRoutes.ts"
import type { SandboxGitAuth, SandboxProviderExecution } from "../SandboxBridge.ts"
import {
  type ManagedSession,
  type SessionContext,
  type SessionHubDeps,
  SessionHubError
} from "./sessionHubTypes.ts"
import { sessionEffectRuntime } from "./sessionStateManager.ts"

export const resolveControlPlaneCallbackOrigin = (
  callbackUrl?: string | undefined
): string | undefined => {
  const candidates = [
    callbackUrl ?? "",
    process.env["OA_PUBLIC_ORIGIN"] ?? "",
    process.env["OA_CONTROL_PLANE_ORIGIN"] ?? ""
  ]
  for (const raw of candidates) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    try {
      return new URL(trimmed).origin
    } catch {
      // try next
    }
  }
  return undefined
}

export const resolveControlPlanePublicOrigin = (): string => {
  const explicit = (
    process.env["OA_PUBLIC_ORIGIN"] ??
    process.env["OA_CONTROL_PLANE_ORIGIN"] ??
    ""
  ).trim()
  if (explicit.length > 0) return explicit.replace(/\/+$/, "")
  const vercelUrl = (process.env["VERCEL_URL"] ?? "").trim()
  if (vercelUrl.length > 0) {
    return vercelUrl.startsWith("http") ? vercelUrl.replace(/\/+$/, "") : `https://${vercelUrl}`
  }
  return "https://openagents.com"
}

export const createSessionTurnContextHelpers = (deps: SessionHubDeps) => {
  const {
    store,
    envStore,
    teamProjectStore,
    projectWorkspaceStore,
    ghStoreOpt,
    workosOpt,
    ghPrServiceOpt,
    mcpVaultOpt,
    mcpGatewayOpt,
    scopedConnectorsOpt,
    memoryLedgerStoreOpt,
    providerAccountServiceOpt,
    goalVerifier,
    callbacks
  } = deps

  const resolveProviderExecutionForTurn = (params: {
    readonly accountId: string
    readonly providerAccountId: string
    readonly harness: ProviderHarness
    readonly target: "cloud" | "local"
    readonly callbackUrl?: string | undefined
  }): Effect.Effect<SandboxProviderExecution | undefined, SessionHubError> =>
    Effect.gen(function*() {
      if (
        providerAccountServiceOpt._tag !== "Some" ||
        params.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID
      ) {
        return undefined
      }
      const resolved = yield* providerAccountServiceOpt.value
        .resolveCredentialsForExecution(params.accountId, params.providerAccountId, {
          target: params.target
        })
        .pipe(
          Effect.mapError((err: ProviderAccountError) => new SessionHubError(err.message, err.status))
        )
      const serialized = yield* serializeResolvedCredentialsForExecution(resolved).pipe(
        Effect.mapError((err: ProviderAccountError) => new SessionHubError(err.message, err.status))
      )
      const cpOrigin = resolveControlPlaneCallbackOrigin(params.callbackUrl)
      return {
        providerAccountId: params.providerAccountId,
        provider: resolved.provider,
        harness: params.harness,
        authKind: resolved.account.authKind,
        ...(resolved.account.backend !== undefined ? { backend: resolved.account.backend } : {}),
        ...(cpOrigin !== undefined
          ? {
              tokenBrokerUrl: `${cpOrigin}/api/internal/sandbox/provider-token`,
              statusCallbackUrl: `${cpOrigin}/api/internal/sandbox/provider-status`
            }
          : {}),
        credentials: serialized.credential
      }
    })

  const resolvePinnedMemoryContext = (params: {
    readonly accountId: string
    readonly projectId?: string | undefined
    readonly teamId?: string | undefined
    readonly query?: string | undefined
    readonly memoryProxyAvailable: boolean
  }): Effect.Effect<PinnedMemoryContextInput | undefined> =>
    Effect.gen(function*() {
      if (memoryLedgerStoreOpt._tag !== "Some") return undefined
      const memStore = memoryLedgerStoreOpt.value
      const scopes: Array<MemoryScopeTarget> = [
        { scope: "user", ownerKey: params.accountId }
      ]
      const cleanProjectId = (params.projectId ?? "").trim()
      if (cleanProjectId.length > 0) {
        scopes.push({ scope: "project", ownerKey: cleanProjectId })
      }
      const cleanTeamId = (params.teamId ?? "").trim()
      if (cleanTeamId.length > 0) {
        scopes.push({ scope: "team", ownerKey: cleanTeamId })
      }

      const res = yield* memStore
        .searchFacts(params.accountId, {
          scopes,
          limit: 100
        })
        .pipe(Effect.orElseSucceed(() => null))

      if (res === null) {
        return params.memoryProxyAvailable
          ? { facts: [], conflicts: [], memoryProxyAvailable: true }
          : undefined
      }

      const activeFacts = res.facts
        .map((r) => r.fact)
        .filter((f) => f.state === "current" && f.text.trim().length > 0)

      let orderedFacts = activeFacts
      const trimmedQuery = (params.query ?? "").trim()
      if (trimmedQuery.length > 0 && activeFacts.length > 1) {
        const matched = rankMemoryFacts(activeFacts, trimmedQuery, activeFacts.length)
        if (matched.length > 0) {
          const matchedIds = new Set(matched.map((m) => m.fact.factId))
          orderedFacts = [
            ...matched.map((m) => m.fact),
            ...activeFacts.filter((f) => !matchedIds.has(f.factId))
          ]
        }
      }

      const facts: ReadonlyArray<PinnedMemoryFactInput> = orderedFacts.map((f) => ({
        scope: f.scope,
        ownerKey: f.ownerKey,
        key: f.key,
        version: f.version,
        text: f.text,
        state: f.state
      }))

      const conflicts: ReadonlyArray<PinnedMemoryConflictInput> = res.conflicts
        .filter((c) => c.versions.length > 0)
        .map((c) => ({
          scope: c.scope,
          ownerKey: c.ownerKey,
          key: c.key,
          versions: c.versions.map((v) => ({
            version: v.version,
            text: v.text
          }))
        }))

      if (facts.length === 0 && conflicts.length === 0 && !params.memoryProxyAvailable) {
        return undefined
      }

      return {
        facts,
        conflicts,
        memoryProxyAvailable: params.memoryProxyAvailable
      }
    })

  const resolveLiveProjectMcpContext = (
    accountId: string,
    projectId: string,
    wsConnectors: ReadonlyArray<{
      readonly connectorSlug: string
      readonly name: string
      readonly category: string
      readonly enabled: boolean
      readonly liveToolsMounted?: boolean | undefined
    }>
  ) =>
    Effect.gen(function*() {
      const resolveScopedLiveConnectors = () =>
        Effect.gen(function*() {
          if (!scopedConnectorsOpt || scopedConnectorsOpt._tag !== "Some") {
            return [] as Array<{
              readonly id: string
              readonly name: string
              readonly category: string
              readonly tools: ReadonlyArray<{
                readonly qualifiedName: string
                readonly description?: string | undefined
              }>
            }>
          }
          let teamId: string | null = null
          let teamName: string | undefined = undefined
          if (teamProjectStore._tag === "Some") {
            const proj = yield* teamProjectStore.value
              .getProject(accountId, projectId)
              .pipe(Effect.orElseSucceed(() => null))
            if (proj?.teamId) {
              teamId = proj.teamId
              const details = yield* teamProjectStore.value
                .getTeam(accountId, proj.teamId)
                .pipe(Effect.orElseSucceed(() => null))
              if (details) teamName = details.team.name
            }
          }
          const resolved = yield* scopedConnectorsOpt.value
            .resolveEffectiveProjectConnectors({
              callerAccountId: accountId,
              projectId,
              teamId,
              ...(teamName ? { teamName } : {}),
              isTeamMember: true
            })
            .pipe(Effect.orElseSucceed(() => null))
          if (!resolved) return []
          return resolved.effectiveMounts.map((m) => {
            const folderLabel =
              m.resourceFilter.kind === "google_drive" || m.resourceFilter.kind === "dropbox"
                ? m.resourceFilter.rootFolderName
                : m.resourceFilter.resourceName ?? m.alias
            const inh = m.inheritedFromTeamName ? `, inherited from ${m.inheritedFromTeamName}` : ""
            const tools =
              m.provider === "google_drive" || m.provider === "google_workspace"
                ? [
                    {
                      qualifiedName: "openagents.drive.list_files",
                      description: `List files in Google Drive mount_id="${m.mountId}" (${folderLabel})`
                    },
                    {
                      qualifiedName: "openagents.drive.search_files",
                      description: `Search files in Google Drive mount_id="${m.mountId}" (${folderLabel})`
                    },
                    {
                      qualifiedName: "openagents.drive.read_file",
                      description: `Read or export a file from Google Drive mount_id="${m.mountId}"`
                    },
                    {
                      qualifiedName: "openagents.drive.create_or_update_file",
                      description: `Create or update a file in Google Drive mount_id="${m.mountId}" (${m.accessMode})`
                    },
                    {
                      qualifiedName: "openagents.drive.sync_now",
                      description: `Sync Google Drive mount_id="${m.mountId}"`
                    }
                  ]
                : []
            return {
              id: m.mountId,
              name: `${m.displayName} [mount_id=${m.mountId}, folder="${folderLabel}", ${m.accessMode}${inh}]`,
              category: m.provider === "google_drive" || m.provider === "google_workspace" ? "Google Drive" : "OAuth",
              tools
            }
          })
        })

      const scopedLive = yield* resolveScopedLiveConnectors()

      if (mcpVaultOpt._tag !== "Some" || mcpGatewayOpt._tag !== "Some") {
        const baseLive = filterLiveMountedConnectors(wsConnectors).map((c) => ({
          id: c.connectorSlug,
          name: c.name,
          category: c.category
        }))
        return {
          liveConnectors: [...scopedLive, ...baseLive],
          mcpProxyAvailable: scopedLive.length > 0
        }
      }

      const vault = mcpVaultOpt.value
      const gateway = mcpGatewayOpt.value
      const vaultConnectors = yield* vault
        .listConnectors(accountId, projectId)
        .pipe(Effect.orElseSucceed(() => []))

      const readyVault = vaultConnectors.filter(
        (c) =>
          c.enabled &&
          (c.authMode === "none" ||
            (c.authMode === "bearer" && c.hasBearerToken) ||
            (c.authMode === "oauth" && c.hasOAuthToken))
      )

      if (readyVault.length === 0) {
        const baseLive = filterLiveMountedConnectors(wsConnectors).map((c) => ({
          id: c.connectorSlug,
          name: c.name,
          category: c.category
        }))
        return {
          liveConnectors: [...scopedLive, ...baseLive],
          mcpProxyAvailable: scopedLive.length > 0
        }
      }

      const listed = yield* gateway
        .listProjectTools({
          accountId,
          projectId,
          publicOrigin: resolveControlPlanePublicOrigin()
        })
        .pipe(Effect.orElseSucceed(() => null))

      if (!listed) {
        const baseLive = filterLiveMountedConnectors(wsConnectors).map((c) => ({
          id: c.connectorSlug,
          name: c.name,
          category: c.category
        }))
        return {
          liveConnectors: [...scopedLive, ...baseLive],
          mcpProxyAvailable: scopedLive.length > 0
        }
      }

      const blockedIds = new Set<string>([
        ...listed.authRequired.map((a) => a.connectorId),
        ...listed.errors.map((e) => e.connectorId)
      ])
      const healthList = yield* gateway
        .listProjectConnectorHealth(accountId, projectId)
        .pipe(Effect.orElseSucceed(() => []))
      for (const h of healthList) {
        if (h.state === "open") blockedIds.add(h.connectorId)
      }

      const toolsByConnector = new Map<string, Array<GatewayToolDescriptor>>()
      for (const tool of listed.tools) {
        const arr = toolsByConnector.get(tool.connectorId) ?? []
        arr.push(tool)
        toolsByConnector.set(tool.connectorId, arr)
      }

      const liveVault = readyVault.filter((c) => !blockedIds.has(c.id))
      const matchedVaultIds = new Set<string>()

      const enrichedWs = wsConnectors.map((base) => {
        const match = liveVault.find(
          (v) =>
            v.id.toLowerCase() === base.connectorSlug.toLowerCase() ||
            v.name.toLowerCase() === base.name.toLowerCase()
        )
        if (!match) {
          return { ...base, tools: undefined as ReadonlyArray<GatewayToolDescriptor> | undefined }
        }
        matchedVaultIds.add(match.id)
        return {
          ...base,
          liveToolsMounted: true,
          tools: toolsByConnector.get(match.id) ?? []
        }
      })

      const mergedLive: Array<{
        readonly id: string
        readonly name: string
        readonly category: string
        readonly tools?:
          | ReadonlyArray<{
              readonly qualifiedName: string
              readonly description?: string | undefined
            }>
          | undefined
      }> = filterLiveMountedConnectors(enrichedWs).map((c) => ({
        id: c.connectorSlug,
        name: c.name,
        category: c.category,
        ...(c.tools && c.tools.length > 0
          ? {
              tools: c.tools.map((t) => ({
                qualifiedName: t.qualifiedName,
                ...(t.description !== undefined ? { description: t.description } : {})
              }))
            }
          : {})
      }))

      for (const v of liveVault) {
        if (matchedVaultIds.has(v.id)) continue
        const vTools = toolsByConnector.get(v.id) ?? []
        mergedLive.push({
          id: v.id,
          name: v.name,
          category: "MCP",
          ...(vTools.length > 0
            ? {
                tools: vTools.map((t) => ({
                  qualifiedName: t.qualifiedName,
                  ...(t.description !== undefined ? { description: t.description } : {})
                }))
              }
            : {})
        })
      }

      return {
        liveConnectors: [...scopedLive, ...mergedLive],
        mcpProxyAvailable: scopedLive.length > 0 || liveVault.length > 0
      }
    })

  const syncProjectThreadEventEffect = (
    managed: ManagedSession,
    ev: WorkerEvent,
    extra?: {
      readonly verificationReport?: GoalVerificationReport | undefined
      readonly goalSpec?: GoalSpec | undefined
    }
  ): Effect.Effect<void> => {
    if (projectWorkspaceStore._tag !== "Some") return Effect.void
    const projId = managed.snapshot.projectId
    if (!projId || projId.trim().length === 0) return Effect.void
    if (managed.sessionId.startsWith("coord_")) return Effect.void
    const ws = projectWorkspaceStore.value

    return handleProjectWorkerEvent(
        {
          workspaceStore: ws,
          eventStore: store,
          goalVerifier,
          onGoalReopen: (reopen) =>
            Effect.gen(function*() {
              if (callbacks.startTurn === null) return
              yield* callbacks
                .startTurn(
                  reopen.conversationId,
                  {
                    task: reopen.reopenPrompt,
                    projectId: reopen.projectId,
                    ...(reopen.branchName.trim().length > 0
                      ? { branchName: reopen.branchName }
                      : {}),
                    goalSpec: reopen.spec
                  },
                  {
                    accountId: reopen.accountId,
                    accountKind: managed.accountKind
                  }
                )
                .pipe(Effect.ignore)
            }),
          onPrUrlDetected: (prEvent) =>
            Effect.gen(function*() {
              if (ghPrServiceOpt._tag !== "Some") return
              const gh = ghPrServiceOpt.value
              const token = yield* gh.resolveToken(prEvent.accountId)
              if (!token) return
              const synced = yield* gh
                .syncPullRequest(token, {
                  repoSlug: prEvent.repoSlug,
                  prNumber: prEvent.prNumber
                })
                .pipe(Effect.orElseSucceed(() => null))
              if (!synced) return
              yield* ws
                .upsertPullRequest(prEvent.accountId, prEvent.projectId, {
                  conversationId: prEvent.conversationId,
                  repoSlug: synced.repoSlug,
                  prNumber: synced.prNumber,
                  title: synced.title,
                  url: synced.url,
                  branchName: synced.branchName,
                  status: synced.status,
                  additions: synced.additions,
                  deletions: synced.deletions,
                  ciPassed: synced.ciPassed,
                  ciInProgress: synced.ciInProgress,
                  ciFailed: synced.ciFailed
                })
                .pipe(Effect.ignore)
            }),
          onScheduleAutoContinue: (autoEvent) =>
            Effect.gen(function*() {
              yield* Effect.sleep(Duration.millis(Math.max(0, autoEvent.delayMs)))
              if (callbacks.startTurn === null) return
              const runTurn = callbacks.startTurn
              const latestWs = yield* ws
                .getWorkspace(autoEvent.accountId, autoEvent.projectId)
                .pipe(Effect.orElseSucceed(() => null))
              if (
                !latestWs ||
                latestWs.project.paused === true ||
                latestWs.project.autoContinueOnLimitReset === false
              ) {
                return
              }
              yield* ws
                .updateThreadState(
                  autoEvent.accountId,
                  autoEvent.projectId,
                  autoEvent.conversationId,
                  {
                    triageState: "working",
                    triageSummary: "Resumed automatically after usage limit reset",
                    unread: false
                  }
                )
                .pipe(Effect.ignore)
              yield* runTurn(
                autoEvent.conversationId,
                {
                  task: "Usage limits have reset — please continue cleanly from where you left off.",
                  projectId: autoEvent.projectId,
                  ...(autoEvent.branchName.trim().length > 0
                    ? { branchName: autoEvent.branchName }
                    : {})
                },
                {
                  accountId: autoEvent.accountId,
                  accountKind: managed.accountKind
                }
              ).pipe(Effect.ignore)
            }).pipe(Effect.ignore, Effect.forkIn(managed.scope), Effect.asVoid),
          onDrainThread: (thread) =>
            Effect.gen(function*() {
              if (callbacks.startTurn === null) return
              const events = yield* store
                .listEvents(managed.accountId, thread.conversationId, undefined, 20)
                .pipe(Effect.orElseSucceed(() => []))
              const firstUser = events.find(
                (e) => e.kind === "user_message" && e.text.trim().length > 0
              )
              const queuedPrompt = firstUser?.text.trim() || thread.title
              if (queuedPrompt.length === 0) return
              yield* ws
                .updateThreadState(managed.accountId, thread.projectId, thread.conversationId, {
                  triageState: "working",
                  triageSummary: "Dequeued and started automatically",
                  unread: false
                })
                .pipe(Effect.ignore)
              yield* callbacks
                .startTurn(
                  thread.conversationId,
                  {
                    task: queuedPrompt,
                    projectId: thread.projectId,
                    branchName: thread.branchName,
                    ...(thread.model.trim().length > 0 ? { model: thread.model } : {}),
                    effort: thread.effort
                  },
                  {
                    accountId: managed.accountId,
                    accountKind: managed.accountKind
                  }
                )
                .pipe(Effect.ignore)
            })
        },
        {
          accountId: managed.accountId,
          projectId: projId,
          conversationId: managed.sessionId,
          event: ev,
          snapshot: managed.snapshot,
          cwd: managed.snapshot.cwd || undefined,
          turnId: managed.currentTurnId || undefined,
          ...(extra?.verificationReport !== undefined
            ? { verificationReport: extra.verificationReport }
            : {}),
          ...(extra?.goalSpec !== undefined ? { goalSpec: extra.goalSpec } : {})
        }
      ).pipe(Effect.ignore)
  }

  const syncProjectThreadEvent = (
    managed: ManagedSession,
    ev: WorkerEvent,
    extra?: {
      readonly verificationReport?: GoalVerificationReport | undefined
      readonly goalSpec?: GoalSpec | undefined
    }
  ): void => {
    const eff = syncProjectThreadEventEffect(managed, ev, extra)
    if (eff === Effect.void) return
    sessionEffectRuntime.runFork(eff.pipe(Effect.forkIn(managed.scope)))
  }

  const resolveStoredGitAuth = (
    accountId: string,
    ctx?: SessionContext | undefined
  ): Effect.Effect<SandboxGitAuth | undefined> =>
    Effect.gen(function*() {
      if (workosOpt._tag === "Some" && workosOpt.value.enabled && ctx?.workosUserId) {
        const creds = yield* workosOpt.value
          .getGitHubCredentials({
            userId: ctx.workosUserId,
            organizationId: ctx.organizationId,
            fallbackName: ctx.label,
            fallbackEmail: ctx.email
          })
          .pipe(Effect.orElseSucceed(() => null))
        if (creds !== null) {
          return {
            token: Redacted.value(creds.token),
            login: creds.login,
            name: creds.name,
            email: creds.email
          }
        }
      }
      if (ghStoreOpt._tag === "Some") {
        const stored = yield* ghStoreOpt.value
          .get(accountId)
          .pipe(Effect.orElseSucceed(() => null))
        if (stored !== null) {
          return {
            token: Redacted.value(stored.token),
            login: stored.login || "x-access-token",
            name: stored.name || ctx?.label || "OpenAgents User",
            email: stored.email || ctx?.email || "user@openagents.com"
          }
        }
      }
      return undefined
    })

  const resolveTurnRepos = (
    accountId: string,
    req: StartTurnRequest,
    scopeCtx?: {
      readonly activeTeam?: EnvironmentScopeTeam | null | undefined
      readonly activeProject?: EnvironmentScopeProject | null | undefined
    }
  ): Effect.Effect<{
    readonly repos?: ReadonlyArray<EnvironmentRepo> | undefined
    readonly setupCommand?: string | undefined
  }> =>
    Effect.gen(function*() {
      if (req.repos !== undefined) {
        return { repos: req.repos, setupCommand: req.setupCommand }
      }
      if (envStore._tag !== "Some") {
        return { repos: undefined, setupCommand: req.setupCommand }
      }
      if (req.environmentId) {
        const explicitEnv = yield* envStore.value
          .get(accountId, req.environmentId)
          .pipe(Effect.orElseSucceed(() => null))
        if (explicitEnv) {
          return {
            repos: explicitEnv.repos,
            setupCommand: req.setupCommand ?? (explicitEnv.setupCommand || undefined)
          }
        }
      }
      const [allEnvs, teamsBundle] = yield* Effect.all([
        envStore.value.list(accountId).pipe(Effect.orElseSucceed(() => [])),
        teamProjectStore._tag === "Some"
          ? teamProjectStore.value
              .listTeams(accountId)
              .pipe(Effect.orElseSucceed(() => ({ teams: [], pendingInvitations: [] })))
          : Effect.succeed({ teams: [], pendingInvitations: [] })
      ])
      const resolved = resolveActiveEnvironment({
        environments: allEnvs,
        activeEnvId: null,
        activeTeam: scopeCtx?.activeTeam ?? null,
        activeProject: scopeCtx?.activeProject ?? null,
        teams: teamsBundle.teams,
        ...(scopeCtx?.activeProject ? { projects: [scopeCtx.activeProject] } : {})
      })
      return {
        repos: resolved.repos,
        setupCommand: req.setupCommand ?? (resolved.setupCommand || undefined)
      }
    })

  return {
    resolveProviderExecutionForTurn,
    resolvePinnedMemoryContext,
    resolveLiveProjectMcpContext,
    syncProjectThreadEvent,
    syncProjectThreadEventEffect,
    resolveStoredGitAuth,
    resolveTurnRepos
  }
}

export type SessionTurnContextHelpers = ReturnType<typeof createSessionTurnContextHelpers>
