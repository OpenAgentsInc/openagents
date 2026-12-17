import { Effect, Redacted } from "effect"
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
    envStore,
    teamProjectStore,
    ghStoreOpt,
    workosOpt,
    mcpVaultOpt,
    mcpGatewayOpt,
    memoryLedgerStoreOpt,
    providerAccountServiceOpt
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
      const scopedLive: Array<{
        readonly id: string
        readonly name: string
        readonly category: string
        readonly tools: ReadonlyArray<{
          readonly qualifiedName: string
          readonly description?: string | undefined
        }>
      }> = []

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
    _managed: ManagedSession,
    _ev: WorkerEvent,
    _extra?: {
      readonly verificationReport?: GoalVerificationReport | undefined
      readonly goalSpec?: GoalSpec | undefined
    }
  ): Effect.Effect<void> => Effect.void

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
