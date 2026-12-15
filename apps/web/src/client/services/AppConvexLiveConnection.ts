import { ConvexClient } from "convex/browser"
import { makeFunctionReference } from "convex/server"
import { Context, Duration, Effect, Fiber, Layer, ManagedRuntime, Schedule } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  type AppConversationSnapshot,
  type AppConversationSummary,
  type AppLiveAccountProfile,
  type AppLiveCreditStatus,
  type AppLiveGitHubStatus,
  type AppLiveTeamDetails,
  type AppLiveTeamsBundle,
  type ConvexConversationSummary,
  type ConvexSessionSnapshotWire,
  DEFAULT_CONVEX_URL,
  extractConvexEnvironmentRepos,
  mapConvexSnapshotToAppMessages,
  normalizeConvexAccountProfile,
  normalizeConvexConversations,
  normalizeConvexCreditStatus,
  normalizeConvexGitHubStatus,
  normalizeConvexTeamDetails,
  normalizeConvexTeamsBundle
} from "./SharedSyncNormalizer.ts"
import {
  conversationsListHasVaultV2Ciphertext,
  hydrateConvexConversationsIfEncrypted,
  hydrateConvexProjectWorkspaceIfEncrypted,
  hydrateConvexSnapshotIfEncrypted,
  isVaultV2CiphertextString,
  projectWorkspaceDocHasVaultV2Ciphertext,
  snapshotPayloadHasVaultV2Ciphertext,
  type KmsCloudJsonGetter
} from "./kmsHydrationBridge.ts"

const FALLBACK_POLL_INTERVAL_MS = 5_000

interface ConvexCreditStatusWire {
  readonly accountId?: string
  readonly balanceUsdMicros?: number
  readonly starterClaimed?: boolean
  readonly starterClaimsUsed?: number
  readonly starterClaimsCap?: number
  readonly starterCapReached?: boolean
  readonly nearestExpiryMs?: number | null
  readonly starterGrant?: {
    readonly expired?: boolean
    readonly githubLogin?: string | null
  } | null
}

export interface AppConvexSyncTokenRef {
  readonly token: string
  readonly expiresAtMs: number
  readonly accountId: string
  readonly convexUrl: string
}

export interface AppConvexSyncClientLike {
  readonly cloudApiGetJson?: KmsCloudJsonGetter | undefined
  hasInFlightWrite(conversationId: string): boolean
  getMinCommittedSeq(conversationId: string): number
  onWriteSettled(listener: (conversationId: string) => void): () => void
  getToken(forceRefresh?: boolean): Promise<AppConvexSyncTokenRef | null>
  listConversations(limit?: number): Promise<ReadonlyArray<AppConversationSummary> | null>
  loadConversationSnapshot(conversationId: string): Promise<AppConversationSnapshot | null>
  getCreditStatus(): Promise<AppLiveCreditStatus | null>
  listTeams(): Promise<AppLiveTeamsBundle | null>
  getTeamDetails(teamId: string): Promise<AppLiveTeamDetails | null>
  listProjects(teamId: string | null): Promise<ReadonlyArray<unknown> | null>
  listEnvironmentRepos(): Promise<ReadonlyArray<string> | null>
  getProjectWorkspace(projectId: string): Promise<unknown>
  getGitHubStatus(): Promise<AppLiveGitHubStatus | null>
  getAccountProfile(): Promise<AppLiveAccountProfile | null>
  listDesktopHosts(): Promise<ReadonlyArray<unknown> | null>
}

const LIST_CONVERSATIONS_QUERY = makeFunctionReference<
  "query",
  { readonly archived?: boolean; readonly limit?: number },
  ReadonlyArray<ConvexConversationSummary>
>("conversations:list")

const SESSION_SNAPSHOT_QUERY = makeFunctionReference<
  "query",
  { readonly conversationId: string },
  ConvexSessionSnapshotWire
>("snapshots:getSessionSnapshot")

const CREDIT_STATUS_QUERY = makeFunctionReference<
  "query",
  { readonly teamId?: string },
  ConvexCreditStatusWire
>("accounts:getCreditStatus")

const TEAMS_LIST_QUERY = makeFunctionReference<
  "query",
  Record<string, never>,
  unknown
>("teams:list")

const TEAM_GET_QUERY = makeFunctionReference<
  "query",
  { readonly teamId: string },
  unknown
>("teams:get")

const PROJECTS_LIST_QUERY = makeFunctionReference<
  "query",
  { readonly teamId?: string; readonly includeArchived?: boolean },
  ReadonlyArray<unknown>
>("projects:list")

const ENVIRONMENTS_LIST_QUERY = makeFunctionReference<
  "query",
  Record<string, never>,
  ReadonlyArray<unknown>
>("environments:list")

const PROJECT_WORKSPACE_QUERY = makeFunctionReference<
  "query",
  { readonly projectId: string },
  unknown
>("projectWorkspace:getWorkspace")

const GITHUB_STATUS_QUERY = makeFunctionReference<
  "query",
  Record<string, never>,
  unknown
>("github:getStatus")

const ACCOUNT_ME_QUERY = makeFunctionReference<
  "query",
  Record<string, never>,
  unknown
>("accounts:me")

const DESKTOP_LIST_HOSTS_QUERY = makeFunctionReference<
  "query",
  Record<string, never>,
  ReadonlyArray<unknown>
>("desktop:listHosts")

const RSI_LIST_LOOPS_BY_ACCOUNT_QUERY = makeFunctionReference<
  "query",
  { readonly promotionLimit?: number },
  unknown
>("rsi:listRsiLoopsByAccount")

export interface AppConvexLiveConnectionOptions {
  readonly syncClient: AppConvexSyncClientLike
  readonly onConversations: (
    accountId: string,
    conversations: ReadonlyArray<AppConversationSummary>
  ) => void
  readonly onSnapshot: (
    accountId: string,
    snapshot: AppConversationSnapshot
  ) => void
  readonly onCreditsStatus?:
    | ((accountId: string, credits: AppLiveCreditStatus) => void)
    | undefined
  readonly onTeams?:
    | ((accountId: string, bundle: AppLiveTeamsBundle) => void)
    | undefined
  readonly onTeamDetails?:
    | ((accountId: string, details: AppLiveTeamDetails) => void)
    | undefined
  readonly onProjects?:
    | ((accountId: string, teamId: string | null, projects: ReadonlyArray<unknown>) => void)
    | undefined
  readonly onCachedRepos?:
    | ((accountId: string, repos: ReadonlyArray<string>) => void)
    | undefined
  readonly onProjectWorkspace?:
    | ((accountId: string, projectId: string, rawWorkspace: unknown) => void)
    | undefined
  readonly onGitHubStatus?:
    | ((accountId: string, status: AppLiveGitHubStatus) => void)
    | undefined
  readonly onAccountProfile?:
    | ((accountId: string, profile: AppLiveAccountProfile) => void)
    | undefined
  readonly onDesktopHosts?:
    | ((accountId: string, rawHosts: ReadonlyArray<unknown>) => void)
    | undefined
  readonly onRsiLoops?:
    | ((accountId: string, rawPayload: unknown) => void)
    | undefined
}

export class AppConvexLiveConnection {
  private readonly syncClient: AppConvexSyncClientLike
  private readonly runtime = ManagedRuntime.make(Layer.empty)
  private readonly onConversations: (
    accountId: string,
    conversations: ReadonlyArray<AppConversationSummary>
  ) => void
  private readonly onSnapshot: (
    accountId: string,
    snapshot: AppConversationSnapshot
  ) => void
  private readonly onCreditsStatus:
    | ((accountId: string, credits: AppLiveCreditStatus) => void)
    | undefined
  private readonly onTeams:
    | ((accountId: string, bundle: AppLiveTeamsBundle) => void)
    | undefined
  private readonly onTeamDetails:
    | ((accountId: string, details: AppLiveTeamDetails) => void)
    | undefined
  private readonly onProjects:
    | ((accountId: string, teamId: string | null, projects: ReadonlyArray<unknown>) => void)
    | undefined
  private readonly onCachedRepos:
    | ((accountId: string, repos: ReadonlyArray<string>) => void)
    | undefined
  private readonly onProjectWorkspace:
    | ((accountId: string, projectId: string, rawWorkspace: unknown) => void)
    | undefined
  private readonly onGitHubStatus:
    | ((accountId: string, status: AppLiveGitHubStatus) => void)
    | undefined
  private readonly onAccountProfile:
    | ((accountId: string, profile: AppLiveAccountProfile) => void)
    | undefined
  private readonly onDesktopHosts:
    | ((accountId: string, rawHosts: ReadonlyArray<unknown>) => void)
    | undefined
  private readonly onRsiLoops:
    | ((accountId: string, rawPayload: unknown) => void)
    | undefined
  private accountId = ""
  private watchedConversationId = ""
  private watchedProjectsTeamId: string | null = null
  private watchedTeamDetailsId = ""
  private watchedProjectWorkspaceId = ""
  private client: ConvexClient | null = null
  private unsubConversations: (() => void) | null = null
  private unsubSnapshot: (() => void) | null = null
  private unsubCredits: (() => void) | null = null
  private unsubTeams: (() => void) | null = null
  private unsubTeamDetails: (() => void) | null = null
  private unsubProjects: (() => void) | null = null
  private unsubEnvironments: (() => void) | null = null
  private unsubProjectWorkspace: (() => void) | null = null
  private unsubGitHubStatus: (() => void) | null = null
  private unsubAccountProfile: (() => void) | null = null
  private unsubDesktopHosts: (() => void) | null = null
  private unsubRsiLoops: (() => void) | null = null
  private unsubWriteSettled: (() => void) | null = null
  private pollFiber: Fiber.Fiber<unknown, never> | null = null
  private startGen = 0
  private snapshotFetchGen = 0
  private conversationsHydrateGen = 0
  private projectWorkspaceHydrateGen = 0
  private lastDeliveredSeqByConv = new Map<string, number>()
  private pendingResyncAfterWrite = new Set<string>()
  private wsConnected = false

  constructor(opts: AppConvexLiveConnectionOptions) {
    this.syncClient = opts.syncClient
    this.onConversations = opts.onConversations
    this.onSnapshot = opts.onSnapshot
    this.onCreditsStatus = opts.onCreditsStatus
    this.onTeams = opts.onTeams
    this.onTeamDetails = opts.onTeamDetails
    this.onProjects = opts.onProjects
    this.onCachedRepos = opts.onCachedRepos
    this.onProjectWorkspace = opts.onProjectWorkspace
    this.onGitHubStatus = opts.onGitHubStatus
    this.onAccountProfile = opts.onAccountProfile
    this.onDesktopHosts = opts.onDesktopHosts
    this.onRsiLoops = opts.onRsiLoops
  }

  start(accountId: string): void {
    const trimmed = accountId.trim()
    if (trimmed.length === 0) {
      this.stop()
      return
    }
    if (this.accountId === trimmed && this.client !== null) {
      return
    }
    this.stop()
    this.accountId = trimmed
    const myGen = ++this.startGen

    this.unsubWriteSettled = this.syncClient.onWriteSettled((convId) => {
      if (this.accountId !== trimmed) return
      if (this.pendingResyncAfterWrite.delete(convId) && convId === this.watchedConversationId) {
        void this.refreshConversationHttp(trimmed, convId)
      }
    })

    const pollEffect = Effect.sleep(Duration.millis(FALLBACK_POLL_INTERVAL_MS)).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          if (this.accountId !== trimmed || this.wsConnected) {
            return Effect.void
          }
          return this.refreshNowEffect()
        })
      ),
      Effect.repeat(Schedule.spaced(Duration.millis(FALLBACK_POLL_INTERVAL_MS))),
      Effect.ignore
    )
    this.pollFiber = this.runtime.runFork(pollEffect)

    void this.connectWebSocket(trimmed, myGen)
  }

  watchConversation(conversationId: string): void {
    const next = conversationId.trim()
    if (next === this.watchedConversationId) return
    this.watchedConversationId = next
    if (this.unsubSnapshot !== null) {
      try {
        this.unsubSnapshot()
      } catch (err) { recordNonFatalError("web/convex-live", err, "unsub-snapshot") }
      this.unsubSnapshot = null
    }
    if (this.client !== null && this.accountId.length > 0 && next.length > 0) {
      this.subscribeToSnapshot(this.client, this.accountId, next)
    }
  }

  unwatchConversation(conversationId: string): void {
    if (this.watchedConversationId === conversationId.trim()) {
      this.watchConversation("")
    }
  }

  private subscribeToCredits(
    client: ConvexClient,
    accountId: string,
    teamId: string | null
  ): void {
    if (!this.onCreditsStatus) return
    if (this.unsubCredits !== null) {
      try {
        this.unsubCredits()
      } catch (err) { recordNonFatalError("web/convex-live", err, "unsub-credits") }
      this.unsubCredits = null
    }
    const cleanTeamId = teamId && teamId.trim().length > 0 ? teamId.trim() : undefined
    this.unsubCredits = client.onUpdate(
      CREDIT_STATUS_QUERY,
      cleanTeamId !== undefined ? { teamId: cleanTeamId } : {},
      (rawStatus) => {
        if (this.accountId !== accountId) return
        if ((this.watchedProjectsTeamId ?? undefined) !== cleanTeamId) return
        const normalized = normalizeConvexCreditStatus(rawStatus)
        if (!normalized) return
        this.wsConnected = true
        this.onCreditsStatus?.(accountId, normalized)
      },
      () => {
        // Query errors (e.g. transient token refresh) are recovered by ConvexClient + focus refresh.
      }
    )
  }

  watchProjectsTeam(teamId: string | null): void {
    const next = teamId && teamId.trim().length > 0 ? teamId.trim() : null
    if (next === this.watchedProjectsTeamId) return
    this.watchedProjectsTeamId = next
    if (this.unsubProjects !== null) {
      try {
        this.unsubProjects()
      } catch (err) { recordNonFatalError("web/convex-live", err, "unsub-projects") }
      this.unsubProjects = null
    }
    if (this.client !== null && this.accountId.length > 0 && this.onProjects) {
      this.subscribeToProjects(this.client, this.accountId, next)
    }
    if (this.client !== null && this.accountId.length > 0 && this.onCreditsStatus) {
      this.subscribeToCredits(this.client, this.accountId, next)
    }
  }

  watchTeamDetails(teamId: string | null): void {
    const next = teamId ? teamId.trim() : ""
    if (next === this.watchedTeamDetailsId) return
    this.watchedTeamDetailsId = next
    if (this.unsubTeamDetails !== null) {
      try {
        this.unsubTeamDetails()
      } catch (err) { recordNonFatalError("web/convex-live", err, "unsub-team-details") }
      this.unsubTeamDetails = null
    }
    if (this.client !== null && this.accountId.length > 0 && next.length > 0 && this.onTeamDetails) {
      this.subscribeToTeamDetails(this.client, this.accountId, next)
    }
  }

  unwatchTeamDetails(teamId: string): void {
    if (this.watchedTeamDetailsId === teamId.trim()) {
      this.watchTeamDetails(null)
    }
  }

  watchProjectWorkspace(projectId: string | null): void {
    const next = projectId ? projectId.trim() : ""
    if (next === this.watchedProjectWorkspaceId) return
    this.watchedProjectWorkspaceId = next
    if (this.unsubProjectWorkspace !== null) {
      try {
        this.unsubProjectWorkspace()
      } catch (err) { recordNonFatalError("web/convex-live", err, "unsub-project-workspace") }
      this.unsubProjectWorkspace = null
    }
    if (
      this.client !== null &&
      this.accountId.length > 0 &&
      next.length > 0 &&
      this.onProjectWorkspace
    ) {
      this.subscribeToProjectWorkspace(this.client, this.accountId, next)
    }
  }

  unwatchProjectWorkspace(projectId: string): void {
    if (this.watchedProjectWorkspaceId === projectId.trim()) {
      this.watchProjectWorkspace(null)
    }
  }

  refreshNowEffect(): Effect.Effect<void> {
    return Effect.promise(() => this.refreshNow())
  }

  async refreshNow(): Promise<void> {
    const accountId = this.accountId
    if (accountId.length === 0) return
    if (this.client === null && typeof WebSocket !== "undefined") {
      void this.connectWebSocket(accountId, ++this.startGen)
    }
    const projectsTeamId = this.watchedProjectsTeamId
    const teamDetailsId = this.watchedTeamDetailsId
    const projectWorkspaceId = this.watchedProjectWorkspaceId
    const [
      conversations,
      credits,
      teams,
      teamDetails,
      projects,
      cachedRepos,
      projectWorkspace,
      githubStatus,
      accountProfile,
      desktopHosts
    ] = await Promise.all([
      this.syncClient.listConversations(50),
      this.onCreditsStatus ? this.syncClient.getCreditStatus() : Promise.resolve(null),
      this.onTeams ? this.syncClient.listTeams() : Promise.resolve(null),
      this.onTeamDetails && teamDetailsId.length > 0
        ? this.syncClient.getTeamDetails(teamDetailsId)
        : Promise.resolve(null),
      this.onProjects ? this.syncClient.listProjects(projectsTeamId) : Promise.resolve(null),
      this.onCachedRepos ? this.syncClient.listEnvironmentRepos() : Promise.resolve(null),
      this.onProjectWorkspace && projectWorkspaceId.length > 0
        ? this.syncClient.getProjectWorkspace(projectWorkspaceId)
        : Promise.resolve(null),
      this.onGitHubStatus ? this.syncClient.getGitHubStatus() : Promise.resolve(null),
      this.onAccountProfile ? this.syncClient.getAccountProfile() : Promise.resolve(null),
      this.onDesktopHosts ? this.syncClient.listDesktopHosts() : Promise.resolve(null)
    ])
    if (this.accountId !== accountId) return
    if (conversations !== null) {
      this.onConversations(accountId, conversations)
    }
    if (credits !== null && this.onCreditsStatus) {
      this.onCreditsStatus(accountId, credits)
    }
    if (teams !== null && this.onTeams) {
      this.onTeams(accountId, teams)
    }
    if (teamDetails !== null && this.onTeamDetails && this.watchedTeamDetailsId === teamDetailsId) {
      this.onTeamDetails(accountId, teamDetails)
    }
    if (projects !== null && this.onProjects && this.watchedProjectsTeamId === projectsTeamId) {
      this.onProjects(accountId, projectsTeamId, projects)
    }
    if (cachedRepos !== null && this.onCachedRepos) {
      this.onCachedRepos(accountId, cachedRepos)
    }
    if (
      projectWorkspace !== null &&
      this.onProjectWorkspace &&
      this.watchedProjectWorkspaceId === projectWorkspaceId
    ) {
      this.onProjectWorkspace(accountId, projectWorkspaceId, projectWorkspace)
    }
    if (githubStatus !== null && this.onGitHubStatus) {
      this.onGitHubStatus(accountId, githubStatus)
    }
    if (accountProfile !== null && this.onAccountProfile) {
      this.onAccountProfile(accountId, accountProfile)
    }
    if (desktopHosts !== null && this.onDesktopHosts) {
      this.onDesktopHosts(accountId, desktopHosts)
    }
    const convId = this.watchedConversationId
    if (convId.length > 0) {
      await this.refreshConversationHttp(accountId, convId)
    }
  }

  stop(): void {
    this.startGen += 1
    this.snapshotFetchGen += 1
    this.conversationsHydrateGen += 1
    this.projectWorkspaceHydrateGen += 1
    this.accountId = ""
    this.watchedConversationId = ""
    this.watchedProjectsTeamId = null
    this.watchedTeamDetailsId = ""
    this.watchedProjectWorkspaceId = ""
    this.wsConnected = false
    this.lastDeliveredSeqByConv.clear()
    this.pendingResyncAfterWrite.clear()

    if (this.pollFiber !== null) {
      const fiber = this.pollFiber
      this.pollFiber = null
      this.runtime.runFork(Fiber.interrupt(fiber))
    }
    const unsubs = [
      this.unsubSnapshot,
      this.unsubConversations,
      this.unsubCredits,
      this.unsubTeams,
      this.unsubTeamDetails,
      this.unsubProjects,
      this.unsubEnvironments,
      this.unsubProjectWorkspace,
      this.unsubGitHubStatus,
      this.unsubAccountProfile,
      this.unsubDesktopHosts,
      this.unsubRsiLoops
    ]
    this.unsubSnapshot = null
    this.unsubConversations = null
    this.unsubCredits = null
    this.unsubTeams = null
    this.unsubTeamDetails = null
    this.unsubProjects = null
    this.unsubEnvironments = null
    this.unsubProjectWorkspace = null
    this.unsubGitHubStatus = null
    this.unsubAccountProfile = null
    this.unsubDesktopHosts = null
    this.unsubRsiLoops = null
    for (const unsub of unsubs) {
      if (unsub !== null) {
        try {
          unsub()
        } catch (err) { recordNonFatalError("web/convex-live", err, "unsub-teardown") }
      }
    }
    if (this.unsubWriteSettled !== null) {
      this.unsubWriteSettled()
      this.unsubWriteSettled = null
    }
    if (this.client !== null) {
      const closing = this.client
      this.client = null
      void closing.close().catch((err) => { recordNonFatalError("web/convex-live", err, "close-previous-client") })
    }
  }

  dispose(): Promise<void> {
    this.stop()
    return this.runtime.dispose()
  }

  private async connectWebSocket(accountId: string, gen: number): Promise<void> {
    if (typeof WebSocket === "undefined") {
      return
    }
    const grant = await this.syncClient.getToken(false)
    if (gen !== this.startGen || this.accountId !== accountId || !grant) {
      return
    }
    const convexUrl = (grant.convexUrl || DEFAULT_CONVEX_URL).replace(/\/+$/, "")
    let client: ConvexClient
    try {
      client = new ConvexClient(convexUrl, {
        skipConvexDeploymentUrlCheck: true,
        unsavedChangesWarning: false
      })
    } catch {
      return
    }
    if (gen !== this.startGen || this.accountId !== accountId) {
      void client.close().catch((err) => { recordNonFatalError("web/convex-live", err, "close-stale-client") })
      return
    }

    this.client = client
    client.setAuth(async ({ forceRefreshToken }) => {
      const nextGrant = await this.syncClient.getToken(forceRefreshToken)
      return nextGrant?.token ?? null
    })

    const updateConnState = () => {
      try {
        this.wsConnected = client.connectionState().isWebSocketConnected
      } catch {
        this.wsConnected = false
      }
    }
    updateConnState()
    try {
      client.client.subscribeToConnectionState((state) => {
        if (this.client === client) {
          const becameConnected = !this.wsConnected && state.isWebSocketConnected
          this.wsConnected = state.isWebSocketConnected
          if (becameConnected && this.watchedConversationId.length > 0) {
            void this.refreshConversationHttp(accountId, this.watchedConversationId)
          }
        }
      })
    } catch (err) { recordNonFatalError("web/convex-live", err, "connection-state-sub") }

    this.unsubConversations = client.onUpdate(
      LIST_CONVERSATIONS_QUERY,
      { archived: false, limit: 50 },
      (rawList) => {
        if (this.accountId !== accountId || !Array.isArray(rawList)) return
        this.wsConnected = true
        const listGen = ++this.conversationsHydrateGen
        if (conversationsListHasVaultV2Ciphertext(rawList)) {
          void hydrateConvexConversationsIfEncrypted(
            rawList,
            50,
            this.syncClient.cloudApiGetJson
          ).then((hydrated) => {
            if (listGen !== this.conversationsHydrateGen || this.accountId !== accountId) return
            this.onConversations(accountId, normalizeConvexConversations(hydrated))
          })
        } else {
          this.onConversations(accountId, normalizeConvexConversations(rawList))
        }

        const watched = this.watchedConversationId
        if (watched.length > 0) {
          const row = rawList.find(
            (item) => typeof item.externalId === "string" && item.externalId.trim() === watched
          )
          const rowSeq =
            typeof row?.lastEventSeq === "number" && Number.isFinite(row.lastEventSeq)
              ? row.lastEventSeq
              : 0
          const deliveredSeq = this.lastDeliveredSeqByConv.get(watched) ?? 0
          if (rowSeq > deliveredSeq && rowSeq >= 4096) {
            void this.refreshConversationHttp(accountId, watched)
          }
        }
      },
      () => {
        // Query errors (e.g. transient token refresh) are recovered by ConvexClient + focus refresh.
      }
    )

    if (this.onCreditsStatus) {
      this.subscribeToCredits(client, accountId, this.watchedProjectsTeamId)
    }

    if (this.onTeams) {
      this.unsubTeams = client.onUpdate(
        TEAMS_LIST_QUERY,
        {},
        (rawTeams) => {
          if (this.accountId !== accountId) return
          const normalized = normalizeConvexTeamsBundle(rawTeams)
          if (!normalized) return
          this.wsConnected = true
          this.onTeams?.(accountId, normalized)
        },
        () => {
          // Recovered by ConvexClient + focus refresh.
        }
      )
    }

    if (this.onProjects) {
      this.subscribeToProjects(client, accountId, this.watchedProjectsTeamId)
    }

    if (this.onCachedRepos) {
      this.unsubEnvironments = client.onUpdate(
        ENVIRONMENTS_LIST_QUERY,
        {},
        (rawEnvs) => {
          if (this.accountId !== accountId || !Array.isArray(rawEnvs)) return
          this.wsConnected = true
          this.onCachedRepos?.(accountId, extractConvexEnvironmentRepos(rawEnvs))
        },
        () => {
          // Recovered by ConvexClient + focus refresh.
        }
      )
    }

    if (this.onGitHubStatus) {
      this.unsubGitHubStatus = client.onUpdate(
        GITHUB_STATUS_QUERY,
        {},
        (rawStatus) => {
          if (this.accountId !== accountId) return
          this.wsConnected = true
          this.onGitHubStatus?.(accountId, normalizeConvexGitHubStatus(rawStatus))
        },
        () => {
          // Recovered by ConvexClient + focus refresh.
        }
      )
    }

    if (this.onAccountProfile) {
      this.unsubAccountProfile = client.onUpdate(
        ACCOUNT_ME_QUERY,
        {},
        (rawMe) => {
          if (this.accountId !== accountId) return
          const normalized = normalizeConvexAccountProfile(rawMe)
          if (!normalized) return
          this.wsConnected = true
          this.onAccountProfile?.(accountId, normalized)
        },
        () => {
          // Recovered by ConvexClient + focus refresh.
        }
      )
    }

    if (this.onDesktopHosts) {
      this.unsubDesktopHosts = client.onUpdate(
        DESKTOP_LIST_HOSTS_QUERY,
        {},
        (rawHosts) => {
          if (this.accountId !== accountId || !Array.isArray(rawHosts)) return
          this.wsConnected = true
          this.onDesktopHosts?.(accountId, rawHosts)
        },
        () => {
          // Recovered by ConvexClient + focus refresh.
        }
      )
    }

    if (this.onRsiLoops) {
      this.unsubRsiLoops = client.onUpdate(
        RSI_LIST_LOOPS_BY_ACCOUNT_QUERY,
        { promotionLimit: 30 },
        (rawPayload) => {
          if (this.accountId !== accountId) return
          this.wsConnected = true
          this.onRsiLoops?.(accountId, rawPayload)
        },
        () => {
          // Safe fallback when Convex RSI functions are not yet deployed or token refreshes.
        }
      )
    }

    if (this.watchedTeamDetailsId.length > 0 && this.onTeamDetails) {
      this.subscribeToTeamDetails(client, accountId, this.watchedTeamDetailsId)
    }

    if (this.watchedProjectWorkspaceId.length > 0 && this.onProjectWorkspace) {
      this.subscribeToProjectWorkspace(client, accountId, this.watchedProjectWorkspaceId)
    }

    if (this.watchedConversationId.length > 0) {
      this.subscribeToSnapshot(client, accountId, this.watchedConversationId)
    }
  }

  private subscribeToProjects(
    client: ConvexClient,
    accountId: string,
    teamId: string | null
  ): void {
    const args: { readonly teamId?: string; readonly includeArchived: boolean } =
      teamId !== null ? { teamId, includeArchived: true } : { includeArchived: true }
    this.unsubProjects = client.onUpdate(
      PROJECTS_LIST_QUERY,
      args,
      (rawProjects) => {
        if (
          this.accountId !== accountId ||
          this.watchedProjectsTeamId !== teamId ||
          !Array.isArray(rawProjects)
        ) {
          return
        }
        this.wsConnected = true
        this.onProjects?.(accountId, teamId, rawProjects)
      },
      () => {
        // Recovered by ConvexClient + focus refresh.
      }
    )
  }

  private subscribeToTeamDetails(
    client: ConvexClient,
    accountId: string,
    teamId: string
  ): void {
    this.unsubTeamDetails = client.onUpdate(
      TEAM_GET_QUERY,
      { teamId },
      (rawDetails) => {
        if (this.accountId !== accountId || this.watchedTeamDetailsId !== teamId) return
        const normalized = normalizeConvexTeamDetails(teamId, rawDetails)
        if (!normalized) return
        this.wsConnected = true
        this.onTeamDetails?.(accountId, normalized)
      },
      () => {
        // Recovered by ConvexClient + focus refresh.
      }
    )
  }

  private subscribeToProjectWorkspace(
    client: ConvexClient,
    accountId: string,
    projectId: string
  ): void {
    this.unsubProjectWorkspace = client.onUpdate(
      PROJECT_WORKSPACE_QUERY,
      { projectId },
      (rawWorkspace) => {
        if (
          this.accountId !== accountId ||
          this.watchedProjectWorkspaceId !== projectId ||
          !rawWorkspace
        ) {
          return
        }
        this.wsConnected = true
        const wsGen = ++this.projectWorkspaceHydrateGen
        if (
          typeof rawWorkspace === "object" &&
          rawWorkspace !== null &&
          !Array.isArray(rawWorkspace) &&
          projectWorkspaceDocHasVaultV2Ciphertext(
            rawWorkspace as { readonly threads?: ReadonlyArray<{ readonly title?: unknown; readonly triageSummary?: unknown; readonly blockedQuestion?: unknown }> | undefined }
          )
        ) {
          void hydrateConvexProjectWorkspaceIfEncrypted(
            rawWorkspace as {
              readonly threads?: ReadonlyArray<{
                readonly externalId?: string | undefined
                readonly id?: string | undefined
                readonly teamId?: string | undefined
                readonly title?: string | undefined
                readonly triageSummary?: string | undefined
                readonly blockedQuestion?: string | undefined
              }> | undefined
            },
            100,
            this.syncClient.cloudApiGetJson
          ).then((hydrated) => {
            if (
              wsGen !== this.projectWorkspaceHydrateGen ||
              this.accountId !== accountId ||
              this.watchedProjectWorkspaceId !== projectId
            ) {
              return
            }
            this.onProjectWorkspace?.(accountId, projectId, hydrated)
          })
          return
        }
        this.onProjectWorkspace?.(accountId, projectId, rawWorkspace)
      },
      () => {
        // Recovered by ConvexClient + focus refresh.
      }
    )
  }

  private subscribeToSnapshot(
    client: ConvexClient,
    accountId: string,
    conversationId: string
  ): void {
    this.unsubSnapshot = client.onUpdate(
      SESSION_SNAPSHOT_QUERY,
      { conversationId },
      (rawSnap) => {
        if (
          this.accountId !== accountId ||
          this.watchedConversationId !== conversationId ||
          !rawSnap ||
          typeof rawSnap !== "object"
        ) {
          return
        }
        this.wsConnected = true
        if (this.syncClient.hasInFlightWrite(conversationId)) {
          this.pendingResyncAfterWrite.add(conversationId)
          return
        }
        const events = Array.isArray(rawSnap.events) ? rawSnap.events : []
        const convSeq =
          typeof rawSnap.conversation?.lastEventSeq === "number" &&
          Number.isFinite(rawSnap.conversation.lastEventSeq)
            ? rawSnap.conversation.lastEventSeq
            : 0
        const lastEventSeq =
          events.length > 0 && typeof events[events.length - 1]?.sequence === "number"
            ? events[events.length - 1]!.sequence!
            : 0

        if (convSeq > lastEventSeq && lastEventSeq > 0) {
          void this.refreshConversationHttp(accountId, conversationId)
          return
        }

        if (snapshotPayloadHasVaultV2Ciphertext(rawSnap)) {
          const snapGen = ++this.snapshotFetchGen
          void hydrateConvexSnapshotIfEncrypted(
            conversationId,
            rawSnap.conversation,
            events,
            this.syncClient.cloudApiGetJson
          ).then((hydrated) => {
            if (
              snapGen !== this.snapshotFetchGen ||
              this.accountId !== accountId ||
              this.watchedConversationId !== conversationId
            ) {
              return
            }
            if (this.syncClient.hasInFlightWrite(conversationId)) {
              this.pendingResyncAfterWrite.add(conversationId)
              return
            }
            if (
              hydrated.hydrationFailed &&
              (this.lastDeliveredSeqByConv.get(conversationId) ?? 0) > 0
            ) {
              return
            }
            const safeStreamDeltas = Array.isArray(rawSnap.streamDeltas)
              ? rawSnap.streamDeltas.filter((d) => !isVaultV2CiphertextString(d.text))
              : rawSnap.streamDeltas
            const mapped = mapConvexSnapshotToAppMessages(
              {
                ...rawSnap,
                conversation: hydrated.conversation,
                events: hydrated.events,
                streamDeltas: safeStreamDeltas
              },
              { conversationId }
            )
            this.deliverSnapshot(accountId, mapped)
          })
          return
        }

        const mapped = mapConvexSnapshotToAppMessages(rawSnap, { conversationId })
        this.deliverSnapshot(accountId, mapped)
      },
      () => {
        // Recover via focus / fallback HTTP refresh.
      }
    )
  }

  private async refreshConversationHttp(
    accountId: string,
    conversationId: string
  ): Promise<void> {
    if (this.syncClient.hasInFlightWrite(conversationId)) {
      this.pendingResyncAfterWrite.add(conversationId)
      return
    }
    const gen = ++this.snapshotFetchGen
    const snapshot = await this.syncClient.loadConversationSnapshot(conversationId)
    if (
      gen !== this.snapshotFetchGen ||
      this.accountId !== accountId ||
      this.watchedConversationId !== conversationId ||
      snapshot === null
    ) {
      return
    }
    if (this.syncClient.hasInFlightWrite(conversationId)) {
      this.pendingResyncAfterWrite.add(conversationId)
      return
    }
    this.deliverSnapshot(accountId, snapshot)
  }

  private deliverSnapshot(accountId: string, snapshot: AppConversationSnapshot): void {
    const convId = snapshot.conversationId
    if (convId.length === 0) return
    const minCommitted = this.syncClient.getMinCommittedSeq(convId)
    if (minCommitted > 0 && snapshot.lastEventSeq > 0 && snapshot.lastEventSeq < minCommitted) {
      return
    }
    this.lastDeliveredSeqByConv.set(convId, snapshot.lastEventSeq)
    this.onSnapshot(accountId, snapshot)
  }
}

export class AppConvexLiveConnectionService extends Context.Service<
  AppConvexLiveConnectionService,
  AppConvexLiveConnection
>()("openagents/AppConvexLiveConnectionService") {
  static readonly layer = (
    opts: AppConvexLiveConnectionOptions
  ): Layer.Layer<AppConvexLiveConnectionService> =>
    Layer.effect(
      AppConvexLiveConnectionService,
      Effect.acquireRelease(
        Effect.sync(() => new AppConvexLiveConnection(opts)),
        (conn) => Effect.promise(() => conn.dispose()).pipe(Effect.ignore)
      )
    )
}
