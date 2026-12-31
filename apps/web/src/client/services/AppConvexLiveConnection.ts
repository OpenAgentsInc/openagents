/**
 * Browser Effuse Realtime Connection (`#15135`, `EC-M3a`).
 *
 * Unifies browser live sync onto `@openagentsinc/server-core`
 * `createEffuseLiveClient` over `/_effuse/ws` (`watchQuery` + `conversations.{id}.stream`).
 */
import { Context, Duration, Effect, Fiber, Layer, ManagedRuntime, Schedule } from "effect"
import {
  createEffuseLiveClient,
  type EffuseLiveClient,
  type EffuseWebSocketLike
} from "@openagentsinc/server-core"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { TURN_STATE_COMPLETED, TURN_STATE_FAILED } from "@openagentsinc/shared/turn-recovery.ts"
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
  type ConvexStreamDeltaWire,
  DEFAULT_CONVEX_URL,
  extractConvexEnvironmentRepos,
  mapConvexSnapshotToAppMessages,
  normalizeConvexAccountProfile,
  normalizeConvexConversations,
  normalizeConvexCreditStatus,
  normalizeConvexGitHubStatus,
  normalizeConvexTeamDetails,
  normalizeConvexTeamsBundle,
  readBrowserSyncOrigin,
  toEffuseWebSocketUrl
} from "./SharedSyncNormalizer.ts"
import {
  conversationsListHasVaultV2Ciphertext,
  hydrateConvexConversationsIfEncrypted,
  hydrateConvexSnapshotIfEncrypted,
  isVaultV2CiphertextString,
  snapshotPayloadHasVaultV2Ciphertext,
  type KmsCloudJsonGetter
} from "./kmsHydrationBridge.ts"

const FALLBACK_POLL_INTERVAL_MS = 5_000

const LIST_CONVERSATIONS_QUERY = "conversations:list"
const SESSION_SNAPSHOT_QUERY = "snapshots:getSessionSnapshot"
const CREDIT_STATUS_QUERY = "accounts:getCreditStatus"
const TEAMS_LIST_QUERY = "teams:list"
const TEAM_GET_QUERY = "teams:get"
const ENVIRONMENTS_LIST_QUERY = "environments:list"
const GITHUB_STATUS_QUERY = "github:getStatus"
const ACCOUNT_ME_QUERY = "accounts:me"
const DESKTOP_LIST_HOSTS_QUERY = "desktop:listHosts"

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
  listEnvironmentRepos(): Promise<ReadonlyArray<string> | null>
  getGitHubStatus(): Promise<AppLiveGitHubStatus | null>
  getAccountProfile(): Promise<AppLiveAccountProfile | null>
  listDesktopHosts(): Promise<ReadonlyArray<unknown> | null>
}

export interface AppConvexLiveConnectionOptions {
  readonly syncClient: AppConvexSyncClientLike
  readonly wsUrl?: string | undefined
  readonly webSocketFactory?: ((url: string) => EffuseWebSocketLike) | undefined
  readonly onConversations: (
    accountId: string,
    conversations: ReadonlyArray<AppConversationSummary>
  ) => void
  readonly onSnapshot: (accountId: string, snapshot: AppConversationSnapshot) => void
  readonly onCreditsStatus?: ((accountId: string, credits: AppLiveCreditStatus) => void) | undefined
  readonly onTeams?: ((accountId: string, bundle: AppLiveTeamsBundle) => void) | undefined
  readonly onTeamDetails?: ((accountId: string, details: AppLiveTeamDetails) => void) | undefined
  readonly onProjects?:
    | ((accountId: string, teamId: string | null, projects: ReadonlyArray<unknown>) => void)
    | undefined
  readonly onCachedRepos?:
    | ((accountId: string, repos: ReadonlyArray<string>) => void)
    | undefined
  readonly onProjectWorkspace?:
    | ((accountId: string, projectId: string, rawWorkspace: unknown) => void)
    | undefined
  readonly onGitHubStatus?: ((accountId: string, status: AppLiveGitHubStatus) => void) | undefined
  readonly onAccountProfile?:
    | ((accountId: string, profile: AppLiveAccountProfile) => void)
    | undefined
  readonly onDesktopHosts?:
    | ((accountId: string, rawHosts: ReadonlyArray<unknown>) => void)
    | undefined
}

const isUnmockedHappyDom = (): boolean =>
  typeof navigator !== "undefined" && navigator.userAgent.includes("HappyDOM")

const mergeSnapshotWithChannelDeltas = (
  rawSnap: ConvexSessionSnapshotWire,
  buffered: ReadonlyArray<ConvexStreamDeltaWire>
): ConvexSessionSnapshotWire => {
  if (buffered.length === 0) return rawSnap
  const latestTurn = rawSnap.latestTurn
  if (
    latestTurn &&
    (latestTurn.state === TURN_STATE_COMPLETED || latestTurn.state === TURN_STATE_FAILED)
  ) {
    return rawSnap
  }
  const existing = Array.isArray(rawSnap.streamDeltas) ? rawSnap.streamDeltas : []
  const seen = new Set<string>()
  const merged: Array<ConvexStreamDeltaWire> = []
  for (const d of existing) {
    const key = `${d.turnId ?? ""}:${d.deltaSeq ?? ""}:${d.text ?? ""}`
    seen.add(key)
    merged.push(d)
  }
  for (const d of buffered) {
    if (latestTurn?.turnId && d.turnId && d.turnId !== latestTurn.turnId) continue
    const key = `${d.turnId ?? ""}:${d.deltaSeq ?? ""}:${d.text ?? ""}`
    if (!seen.has(key)) {
      seen.add(key)
      merged.push(d)
    }
  }
  return { ...rawSnap, streamDeltas: merged }
}

export class AppConvexLiveConnection {
  private readonly syncClient: AppConvexSyncClientLike
  private readonly explicitWsUrl: string | undefined
  private readonly webSocketFactory: ((url: string) => EffuseWebSocketLike) | undefined
  private readonly runtime = ManagedRuntime.make(Layer.empty)
  private readonly onConversations: AppConvexLiveConnectionOptions["onConversations"]
  private readonly onSnapshot: AppConvexLiveConnectionOptions["onSnapshot"]
  private readonly onCreditsStatus: AppConvexLiveConnectionOptions["onCreditsStatus"]
  private readonly onTeams: AppConvexLiveConnectionOptions["onTeams"]
  private readonly onTeamDetails: AppConvexLiveConnectionOptions["onTeamDetails"]
  private readonly onCachedRepos: AppConvexLiveConnectionOptions["onCachedRepos"]
  private readonly onGitHubStatus: AppConvexLiveConnectionOptions["onGitHubStatus"]
  private readonly onAccountProfile: AppConvexLiveConnectionOptions["onAccountProfile"]
  private readonly onDesktopHosts: AppConvexLiveConnectionOptions["onDesktopHosts"]

  private accountId = ""
  private watchedConversationId = ""
  private watchedProjectsTeamId: string | null = null
  private watchedTeamDetailsId = ""
  private client: EffuseLiveClient | null = null
  private unsubConversations: (() => void) | null = null
  private unsubSnapshot: (() => void) | null = null
  private unsubStreamChannel: (() => void) | null = null
  private unsubCredits: (() => void) | null = null
  private unsubTeams: (() => void) | null = null
  private unsubTeamDetails: (() => void) | null = null
  private unsubEnvironments: (() => void) | null = null
  private unsubGitHubStatus: (() => void) | null = null
  private unsubAccountProfile: (() => void) | null = null
  private unsubDesktopHosts: (() => void) | null = null
  private unsubWriteSettled: (() => void) | null = null
  private pollFiber: Fiber.Fiber<unknown, never> | null = null
  private startGen = 0
  private snapshotFetchGen = 0
  private conversationsHydrateGen = 0
  private lastDeliveredSeqByConv = new Map<string, number>()
  private latestRawSnapByConv = new Map<string, ConvexSessionSnapshotWire>()
  private channelDeltasByConv = new Map<string, Array<ConvexStreamDeltaWire>>()
  private pendingResyncAfterWrite = new Set<string>()
  private wsConnected = false

  constructor(opts: AppConvexLiveConnectionOptions) {
    this.syncClient = opts.syncClient
    this.explicitWsUrl = opts.wsUrl
    this.webSocketFactory = opts.webSocketFactory
    this.onConversations = opts.onConversations
    this.onSnapshot = opts.onSnapshot
    this.onCreditsStatus = opts.onCreditsStatus
    this.onTeams = opts.onTeams
    this.onTeamDetails = opts.onTeamDetails
    this.onCachedRepos = opts.onCachedRepos
    this.onGitHubStatus = opts.onGitHubStatus
    this.onAccountProfile = opts.onAccountProfile
    this.onDesktopHosts = opts.onDesktopHosts
  }

  start(accountId: string): void {
    const trimmed = accountId.trim()
    if (trimmed.length === 0) {
      this.stop()
      return
    }
    if (this.accountId === trimmed && this.client !== null) return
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
        Effect.suspend(() =>
          this.accountId !== trimmed || this.wsConnected ? Effect.void : this.refreshNowEffect()
        )
      ),
      Effect.repeat(Schedule.spaced(Duration.millis(FALLBACK_POLL_INTERVAL_MS))),
      Effect.ignore
    )
    this.pollFiber = this.runtime.runFork(pollEffect)
    void this.connectWebSocket(trimmed, myGen)
  }

  private clearConversationSubscriptions(): void {
    if (this.unsubSnapshot !== null) {
      try {
        this.unsubSnapshot()
      } catch (err) {
        recordNonFatalError("web/effuse-live", err, "unsub-snapshot")
      }
      this.unsubSnapshot = null
    }
    if (this.unsubStreamChannel !== null) {
      try {
        this.unsubStreamChannel()
      } catch (err) {
        recordNonFatalError("web/effuse-live", err, "unsub-stream-channel")
      }
      this.unsubStreamChannel = null
    }
  }

  watchConversation(conversationId: string): void {
    const next = conversationId.trim()
    if (next === this.watchedConversationId) return
    this.watchedConversationId = next
    this.clearConversationSubscriptions()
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
    client: EffuseLiveClient,
    accountId: string,
    teamId: string | null
  ): void {
    if (!this.onCreditsStatus) return
    if (this.unsubCredits !== null) {
      try {
        this.unsubCredits()
      } catch (err) {
        recordNonFatalError("web/effuse-live", err, "unsub-credits")
      }
      this.unsubCredits = null
    }
    const cleanTeamId = teamId && teamId.trim().length > 0 ? teamId.trim() : undefined
    this.unsubCredits = client.watchQuery(
      CREDIT_STATUS_QUERY,
      cleanTeamId !== undefined ? { teamId: cleanTeamId } : {},
      {
        onSnapshot: (snap) => {
          if (this.accountId !== accountId) return
          if ((this.watchedProjectsTeamId ?? undefined) !== cleanTeamId) return
          const normalized = normalizeConvexCreditStatus(snap.data)
          if (!normalized) return
          this.wsConnected = true
          this.onCreditsStatus?.(accountId, normalized)
        }
      }
    )
  }

  watchProjectsTeam(teamId: string | null): void {
    const next = teamId && teamId.trim().length > 0 ? teamId.trim() : null
    if (next === this.watchedProjectsTeamId) return
    this.watchedProjectsTeamId = next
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
      } catch (err) {
        recordNonFatalError("web/effuse-live", err, "unsub-team-details")
      }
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

  refreshNowEffect(): Effect.Effect<void> {
    return Effect.promise(() => this.refreshNow())
  }

  async refreshNow(): Promise<void> {
    const accountId = this.accountId
    if (accountId.length === 0) return
    if (this.client === null && (this.webSocketFactory || typeof WebSocket !== "undefined")) {
      void this.connectWebSocket(accountId, ++this.startGen)
    }
    const teamDetailsId = this.watchedTeamDetailsId
    const [
      conversations,
      credits,
      teams,
      teamDetails,
      cachedRepos,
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
      this.onCachedRepos ? this.syncClient.listEnvironmentRepos() : Promise.resolve(null),
      this.onGitHubStatus ? this.syncClient.getGitHubStatus() : Promise.resolve(null),
      this.onAccountProfile ? this.syncClient.getAccountProfile() : Promise.resolve(null),
      this.onDesktopHosts ? this.syncClient.listDesktopHosts() : Promise.resolve(null)
    ])
    if (this.accountId !== accountId) return
    if (conversations !== null) this.onConversations(accountId, conversations)
    if (credits !== null && this.onCreditsStatus) this.onCreditsStatus(accountId, credits)
    if (teams !== null && this.onTeams) this.onTeams(accountId, teams)
    if (teamDetails !== null && this.onTeamDetails && this.watchedTeamDetailsId === teamDetailsId) {
      this.onTeamDetails(accountId, teamDetails)
    }
    if (cachedRepos !== null && this.onCachedRepos) this.onCachedRepos(accountId, cachedRepos)
    if (githubStatus !== null && this.onGitHubStatus) this.onGitHubStatus(accountId, githubStatus)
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
    this.accountId = ""
    this.watchedConversationId = ""
    this.watchedProjectsTeamId = null
    this.watchedTeamDetailsId = ""
    this.wsConnected = false
    this.lastDeliveredSeqByConv.clear()
    this.latestRawSnapByConv.clear()
    this.channelDeltasByConv.clear()
    this.pendingResyncAfterWrite.clear()

    if (this.pollFiber !== null) {
      const fiber = this.pollFiber
      this.pollFiber = null
      this.runtime.runFork(Fiber.interrupt(fiber))
    }
    this.clearConversationSubscriptions()
    const unsubs = [
      this.unsubConversations,
      this.unsubCredits,
      this.unsubTeams,
      this.unsubTeamDetails,
      this.unsubEnvironments,
      this.unsubGitHubStatus,
      this.unsubAccountProfile,
      this.unsubDesktopHosts
    ]
    this.unsubConversations = null
    this.unsubCredits = null
    this.unsubTeams = null
    this.unsubTeamDetails = null
    this.unsubEnvironments = null
    this.unsubGitHubStatus = null
    this.unsubAccountProfile = null
    this.unsubDesktopHosts = null
    for (const unsub of unsubs) {
      if (unsub !== null) {
        try {
          unsub()
        } catch (err) {
          recordNonFatalError("web/effuse-live", err, "unsub-teardown")
        }
      }
    }
    if (this.unsubWriteSettled !== null) {
      this.unsubWriteSettled()
      this.unsubWriteSettled = null
    }
    if (this.client !== null) {
      const closing = this.client
      this.client = null
      try {
        closing.close()
      } catch (err) {
        recordNonFatalError("web/effuse-live", err, "close-previous-client")
      }
    }
  }

  dispose(): Promise<void> {
    this.stop()
    return this.runtime.dispose()
  }

  private async connectWebSocket(accountId: string, gen: number): Promise<void> {
    if (!this.webSocketFactory && (typeof WebSocket === "undefined" || isUnmockedHappyDom())) {
      return
    }
    const grant = await this.syncClient.getToken(false)
    if (gen !== this.startGen || this.accountId !== accountId) return
    const browserOrigin = readBrowserSyncOrigin()
    if (!grant && !this.explicitWsUrl && !browserOrigin) return

    const baseHttpUrl = (grant?.convexUrl || browserOrigin || DEFAULT_CONVEX_URL).replace(/\/+$/, "")
    const baseWsUrl =
      this.explicitWsUrl && this.explicitWsUrl.trim().length > 0
        ? this.explicitWsUrl.trim()
        : toEffuseWebSocketUrl(baseHttpUrl)

    const client = createEffuseLiveClient({
      resolveUrl: async () => {
        const latestGrant = await this.syncClient.getToken(false)
        if (latestGrant && latestGrant.token.length > 0) {
          const sep = baseWsUrl.includes("?") ? "&" : "?"
          return `${baseWsUrl}${sep}token=${encodeURIComponent(latestGrant.token)}`
        }
        return baseWsUrl
      },
      ...(this.webSocketFactory !== undefined ? { webSocketFactory: this.webSocketFactory } : {}),
      reconnect: { initialDelayMs: 250, maxDelayMs: 10_000 },
      pingIntervalMs: 25_000,
      onConnectionStateChange: (state) => {
        if (this.client !== client) return
        const nowConnected = state === "connected"
        const becameConnected = !this.wsConnected && nowConnected
        this.wsConnected = nowConnected
        if (becameConnected && this.watchedConversationId.length > 0) {
          void this.refreshConversationHttp(accountId, this.watchedConversationId)
        }
      }
    })

    if (gen !== this.startGen || this.accountId !== accountId) {
      client.close()
      return
    }
    this.client = client

    this.unsubConversations = client.watchQuery<ReadonlyArray<ConvexConversationSummary>>(
      LIST_CONVERSATIONS_QUERY,
      { archived: false, limit: 50 },
      {
        onSnapshot: (snap) => {
          const rawList = snap.data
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
        }
      }
    )

    if (this.onCreditsStatus) {
      this.subscribeToCredits(client, accountId, this.watchedProjectsTeamId)
    }

    if (this.onTeams) {
      this.unsubTeams = client.watchQuery(TEAMS_LIST_QUERY, {}, {
        onSnapshot: (snap) => {
          if (this.accountId !== accountId) return
          const normalized = normalizeConvexTeamsBundle(snap.data)
          if (!normalized) return
          this.wsConnected = true
          this.onTeams?.(accountId, normalized)
        }
      })
    }

    if (this.onCachedRepos) {
      this.unsubEnvironments = client.watchQuery<ReadonlyArray<unknown>>(
        ENVIRONMENTS_LIST_QUERY,
        {},
        {
          onSnapshot: (snap) => {
            if (this.accountId !== accountId || !Array.isArray(snap.data)) return
            this.wsConnected = true
            this.onCachedRepos?.(accountId, extractConvexEnvironmentRepos(snap.data))
          }
        }
      )
    }

    if (this.onGitHubStatus) {
      this.unsubGitHubStatus = client.watchQuery(GITHUB_STATUS_QUERY, {}, {
        onSnapshot: (snap) => {
          if (this.accountId !== accountId) return
          this.wsConnected = true
          this.onGitHubStatus?.(accountId, normalizeConvexGitHubStatus(snap.data))
        }
      })
    }

    if (this.onAccountProfile) {
      this.unsubAccountProfile = client.watchQuery(ACCOUNT_ME_QUERY, {}, {
        onSnapshot: (snap) => {
          if (this.accountId !== accountId) return
          const normalized = normalizeConvexAccountProfile(snap.data)
          if (!normalized) return
          this.wsConnected = true
          this.onAccountProfile?.(accountId, normalized)
        }
      })
    }

    if (this.onDesktopHosts) {
      this.unsubDesktopHosts = client.watchQuery<ReadonlyArray<unknown>>(
        DESKTOP_LIST_HOSTS_QUERY,
        {},
        {
          onSnapshot: (snap) => {
            if (this.accountId !== accountId || !Array.isArray(snap.data)) return
            this.wsConnected = true
            this.onDesktopHosts?.(accountId, snap.data)
          }
        }
      )
    }

    if (this.watchedTeamDetailsId.length > 0 && this.onTeamDetails) {
      this.subscribeToTeamDetails(client, accountId, this.watchedTeamDetailsId)
    }

    if (this.watchedConversationId.length > 0) {
      this.subscribeToSnapshot(client, accountId, this.watchedConversationId)
    }

    try {
      await client.connect()
    } catch (err) {
      recordNonFatalError("web/effuse-live", err, "connect-ws")
    }
  }

  private subscribeToTeamDetails(
    client: EffuseLiveClient,
    accountId: string,
    teamId: string
  ): void {
    this.unsubTeamDetails = client.watchQuery(
      TEAM_GET_QUERY,
      { teamId },
      {
        onSnapshot: (snap) => {
          if (this.accountId !== accountId || this.watchedTeamDetailsId !== teamId) return
          const normalized = normalizeConvexTeamDetails(teamId, snap.data)
          if (!normalized) return
          this.wsConnected = true
          this.onTeamDetails?.(accountId, normalized)
        }
      }
    )
  }

  private subscribeToSnapshot(
    client: EffuseLiveClient,
    accountId: string,
    conversationId: string
  ): void {
    this.unsubStreamChannel = client.subscribeChannel<ConvexStreamDeltaWire>(
      `conversations.${conversationId}.stream`,
      {
        onEvent: (_event, payload) => {
          if (
            this.accountId !== accountId ||
            this.watchedConversationId !== conversationId ||
            !payload ||
            typeof payload !== "object"
          ) {
            return
          }
          if (this.syncClient.hasInFlightWrite(conversationId)) return
          const list = this.channelDeltasByConv.get(conversationId) ?? []
          list.push(payload)
          if (list.length > 256) list.splice(0, list.length - 256)
          this.channelDeltasByConv.set(conversationId, list)
          const baseSnap = this.latestRawSnapByConv.get(conversationId) ?? {
            conversation: null,
            events: [],
            streamDeltas: [],
            latestTurn: payload.turnId
              ? { turnId: payload.turnId, state: 1, createdMs: Date.now(), updatedMs: Date.now() }
              : null
          }
          const combined = mergeSnapshotWithChannelDeltas(baseSnap, list)
          if (!snapshotPayloadHasVaultV2Ciphertext(combined)) {
            this.deliverSnapshot(
              accountId,
              mapConvexSnapshotToAppMessages(combined, { conversationId })
            )
          }
        }
      }
    )

    this.unsubSnapshot = client.watchQuery<ConvexSessionSnapshotWire>(
      SESSION_SNAPSHOT_QUERY,
      { conversationId },
      {
        onSnapshot: (frame) => {
          const rawSnap = frame.data
          if (
            this.accountId !== accountId ||
            this.watchedConversationId !== conversationId ||
            !rawSnap ||
            typeof rawSnap !== "object"
          ) {
            return
          }
          this.wsConnected = true
          this.latestRawSnapByConv.set(conversationId, rawSnap)
          const turnDone =
            rawSnap.latestTurn?.state === TURN_STATE_COMPLETED ||
            rawSnap.latestTurn?.state === TURN_STATE_FAILED
          if (turnDone) {
            this.channelDeltasByConv.delete(conversationId)
          }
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

          const buffered = this.channelDeltasByConv.get(conversationId) ?? []
          const mergedRaw = mergeSnapshotWithChannelDeltas(rawSnap, buffered)

          if (snapshotPayloadHasVaultV2Ciphertext(mergedRaw)) {
            const snapGen = ++this.snapshotFetchGen
            void hydrateConvexSnapshotIfEncrypted(
              conversationId,
              mergedRaw.conversation,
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
              const safeStreamDeltas = Array.isArray(mergedRaw.streamDeltas)
                ? mergedRaw.streamDeltas.filter((d) => !isVaultV2CiphertextString(d.text))
                : mergedRaw.streamDeltas
              const mapped = mapConvexSnapshotToAppMessages(
                {
                  ...mergedRaw,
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

          this.deliverSnapshot(
            accountId,
            mapConvexSnapshotToAppMessages(mergedRaw, { conversationId })
          )
        }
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
