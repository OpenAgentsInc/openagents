/**
 * Unified Client Session Manager powering both Offline Solo (`MemoryTransport` + IndexedDB)
 * and Online Cloud Run (`WebSocket` + auto-reconnect `ResumeToken` + SSE Parent Unlock +
 * 4-Bus Web Audio with Streamer Safe Mode + dynamic runtime `WorldContentPack`).
 */

import { Context, Effect, Layer } from "effect"
import {
  FixedClock,
  createWebAudioService,
  type AudioEngineService,
  type InputFrame
} from "@openagentsinc/effect-3d"
import {
  CURRENT_PROTOCOL_VERSION, DEFAULT_ACCESS_GATE_POLICY, DEFAULT_CONTENT_PACK, PROTOCOL_CAPABILITIES,
  applyWorldCommand, computeTerrainDigest, createWorldState, evaluateWorldSchedule, fromWorldSnapshot,
  getModPack, queryAuditLog, renderQrSvg, stepWorldTick, toWorldSnapshot,
  type AccessGatePolicy, type AccessState, type ParentApprovalRequest, type ParentPermissionScope,
  type PlayerState, type Role, type ScheduleEvaluation, type ServerWireMessage, type WorldCommand,
  type WorldContentPack, type WorldSchedule, type WorldSimState, type WorldSnapshot
} from "@openagentsinc/worlds"
import {
  downloadE3dWorldZip, getOrCreateGuestIdentity, importE3dWorldZipFile, listLocalWorlds,
  loadLastLocalWorld, loadWorldLocal, saveWorldLocal, updateGuestDisplayName
} from "./storage.ts"
import type { RendererStatus } from "./renderer.ts"
import { ClientPredictionEngine, OptimisticPieceTracker, RemoteInterpolationBuffer } from "./prediction.ts"
import {
  discoverLanWorlds, parseLanJoinTarget, promoteLanWorldToCloud,
  resolveLanJoinTarget, startLocalLanHost, stopLocalLanHost
} from "./lan-discovery.ts"
import { fetchParentAudit, postParentDecision, postRevokeParentGrant } from "./ui/FamilySection.ts"
import { fetchWorldBackups, requestPersistentStorage, restoreWorldBackup, saveOrSyncWorldBackup } from "./backup-storage.ts"
import { OutageSyncController } from "./resumable-client.ts"
import {
  BUILD_HOTBAR, fetchAuditApi, fetchInviteApi, fetchParentRequestApi, postClassCodeActionApi,
  postConnectTwitchApi, postDemoStreamChatApi, postJoinWorldApi, publishWorldApi, randomId,
  type ClientUiViewState, type HudPanelId
} from "./session-types.ts"

export {
  BUILD_HOTBAR, fetchRuntimeContentPack, type ClientUiViewState, type ConnectionMode,
  type HudPanelId, type PendingInviteInfo, type ToastNotice
} from "./session-types.ts"

export class GameBuilderClientSession {
  readonly audio: AudioEngineService
  readonly clock = new FixedClock({ hz: 30 })
  readonly prediction = new ClientPredictionEngine()
  readonly remoteInterpolation = new RemoteInterpolationBuffer()
  readonly optimisticPieces = new OptimisticPieceTracker()
  readonly outageSync = new OutageSyncController()

  private listeners = new Set<(state: ClientUiViewState) => void>()
  private ws: WebSocket | null = null
  private sse: EventSource | null = null
  private resumeToken: string | null = null
  private seatTicket: string | null = null
  private sessionGen = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private toastTimer: ReturnType<typeof setTimeout> | null = null
  private toastSeq = 0
  private inputSeq = 0
  private manualDisconnect = false
  private authoritativeWorld: WorldSimState | null = null
  private lastSentYaw = 0
  private activeHttpOrigin: string | null = null
  private activeInviteUrlOverride: string | null = null

  state!: ClientUiViewState

  constructor() {
    this.audio = createWebAudioService({ initialStreamerSafeMode: true })
  }

  subscribe(listener: (state: ClientUiViewState) => void): () => void {
    this.listeners.add(listener)
    if (this.state) listener(this.state)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(): void {
    for (const l of this.listeners) l(this.state)
  }

  private patch(partial: Partial<ClientUiViewState>): void {
    this.state = { ...this.state, ...partial }
    this.emit()
    void this.refreshLanWorlds()
  }

  notify(text: string, tone: "info" | "warn" | "error" = "info"): void {
    if (this.toastTimer) clearTimeout(this.toastTimer)
    this.toastSeq += 1
    this.patch({ toast: { id: this.toastSeq, text, tone } })
    this.toastTimer = setTimeout(() => {
      this.patch({ toast: null })
    }, 4500)
  }

  updateRendererStatus(rendererStatus: RendererStatus): void {
    if (
      this.state &&
      this.state.rendererStatus.backend === rendererStatus.backend &&
      this.state.rendererStatus.botGlbLoaded === rendererStatus.botGlbLoaded &&
      this.state.rendererStatus.botTriangles === rendererStatus.botTriangles
    ) {
      return
    }
    this.patch({ rendererStatus })
  }

  setDragActive(dragActive: boolean): void {
    if (this.state?.dragActive === dragActive) return
    this.patch({ dragActive })
  }

  async init(
    initialRendererStatus: RendererStatus,
    contentPack: WorldContentPack = DEFAULT_CONTENT_PACK
  ): Promise<void> {
    const identity = await getOrCreateGuestIdentity()
    const lastSnap = await loadLastLocalWorld()

    const initialWorld = lastSnap
      ? fromWorldSnapshot(lastSnap)
      : createWorldState({
          worldId: randomId("w_local"),
          name: contentPack.defaultWorldName,
          seed: contentPack.defaultSeed,
          ownerActorId: identity.actorId,
          ownerName: identity.displayName,
          ownerPubKey: identity.pubKey,
          inviteCode: "LOCAL42",
          starterTemplateId: contentPack.starterTemplates[1]?.id ?? "mars-42-frontier",
          contentPack,
          nowMs: Date.now()
        })

    if (!lastSnap) {
      await saveWorldLocal(toWorldSnapshot(initialWorld))
    }

    document.title = contentPack.brandTitle

    this.authoritativeWorld = initialWorld
    this.prediction.reset(initialWorld.players[identity.actorId] ?? null)
    this.remoteInterpolation.clear()
    this.optimisticPieces.clear()
    this.lastSentYaw = 0

    this.state = {
      contentPack,
      identity,
      mode: "offline",
      world: initialWorld,
      terrainDigest: computeTerrainDigest(initialWorld.manifest.seed, initialWorld.manifest.generatorVersion),
      selectedSlot: 0,
      targetedPieceId: null,
      openPanel: "none",
      inspectedTargetId: null,
      inspectEntries: [],
      activeChestId: null,
      localWorlds: await listLocalWorlds(),
      lanWorlds: [],
      lanHost: null,
      isLanSession: false,
      inviteUrl: null,
      inviteQrSvg: null,
      twitchChannel: null,
      streamerSafeMode: true,
      musicPlaying: false,
      rendererStatus: initialRendererStatus,
      toast: null,
      lockBanner: null,
      dragActive: false,
      pendingInvite: null,
      childAccountMode: false,
      waitingParentRequest: null,
      parentReviewRequest: null,
      parentReviewGrant: null,
      parentReviewDone: null,
      familyGrants: [],
      familyAudit: [],
      kickedReason: null,
      negotiatedProtocolVersion: null,
      serverProtocolVersion: null,
      negotiatedCapabilities: [],
      compatNotice: null,
      storagePersisted: false,
      worldBackups: []
    }
    void requestPersistentStorage().then((st) => this.patch({ storagePersisted: st.persisted }))

    const pathname = window.location.pathname
    const parentMatch = /^\/parent\/([^/]+)$/.exec(pathname)
    if (parentMatch) {
      await this.loadParentApprovalPage(decodeURIComponent(parentMatch[1]!))
      this.emit()
      return
    }

    const inviteMatch = /^\/j\/([A-Za-z0-9_-]+)$/.exec(pathname)
    if (inviteMatch) {
      await this.loadInviteCode(inviteMatch[1]!)
      this.emit()
      return
    }

    const params = new URLSearchParams(window.location.search)
    const joinCode = params.get("join")
    if (joinCode) {
      await this.loadInviteCode(joinCode)
    }

    this.emit()
    void this.refreshLanWorlds()
  }

  toggleMusic(): void {
    if (this.state.musicPlaying) {
      Effect.runSync(this.audio.stopAmbientLoop())
      this.patch({ musicPlaying: false })
    } else {
      Effect.runSync(this.audio.startAmbientLoop())
      this.patch({ musicPlaying: true })
      this.notify("Music on")
    }
  }

  toggleStreamerSafeMode(): void {
    const next = !this.state.streamerSafeMode
    Effect.runSync(this.audio.setStreamerSafeMode(next))
    this.patch({ streamerSafeMode: next })
    this.notify(
      next
        ? "Safe audio on. Unverified mod audio is blocked."
        : "Safe audio off",
      next ? "info" : "warn"
    )
  }

  testUnverifiedModAudio(): void {
    const res = Effect.runSync(
      this.audio.play({
        cue: "third_party_mod_bgm",
        bus: "music",
        provenance: "mod-unverified",
        gain: 0.3
      })
    )
    if (!res.played) {
      this.notify("Safe audio blocked this mod track", "warn")
    } else {
      this.notify("Mod audio played. Safe audio is off.", "info")
    }
  }

  private playCue(cue: string): void {
    Effect.runSync(
      this.audio.play({
        cue,
        bus: "sfx",
        provenance: "procedural-synth",
        gain: 0.4
      })
    )
  }

  async createOfflineWorld(name: string, seed: string, starterTemplateId?: string): Promise<void> {
    this.disconnectCloud()
    const cleanSeed = seed.trim() || this.state.contentPack.defaultSeed
    const world = createWorldState({
      worldId: randomId("w_local"),
      name: name.trim() || (starterTemplateId ? "Starter World" : `Outpost (${cleanSeed})`),
      seed: cleanSeed,
      ownerActorId: this.state.identity.actorId,
      ownerName: this.state.identity.displayName,
      ownerPubKey: this.state.identity.pubKey,
      inviteCode: randomId("C").slice(2, 8).toUpperCase(),
      starterTemplateId,
      contentPack: this.state.contentPack,
      nowMs: Date.now()
    })
    await saveWorldLocal(toWorldSnapshot(world))
    const localWorlds = await listLocalWorlds()
    this.resetNetcodeState(world)
    this.patch({
      mode: "offline",
      world,
      terrainDigest: computeTerrainDigest(world.manifest.seed, world.manifest.generatorVersion),
      localWorlds,
      inviteUrl: null,
      inviteQrSvg: null,
      openPanel: "none",
      kickedReason: null,
      lockBanner: null,
      negotiatedProtocolVersion: null,
      serverProtocolVersion: null,
      negotiatedCapabilities: [],
      compatNotice: null
    })
    this.playCue("unlock_chime")
    this.notify(
      starterTemplateId
        ? `Started ${world.manifest.name}`
        : `Created ${world.manifest.name}`
    )
  }

  async openLocalWorld(worldId: string): Promise<void> {
    const snap = await loadWorldLocal(worldId)
    if (!snap) return
    this.disconnectCloud()
    const world = fromWorldSnapshot(snap)
    this.resetNetcodeState(world)
    this.patch({
      mode: "offline",
      world,
      terrainDigest: computeTerrainDigest(world.manifest.seed, world.manifest.generatorVersion),
      openPanel: "none",
      inviteUrl: null,
      inviteQrSvg: null,
      kickedReason: null,
      negotiatedProtocolVersion: null,
      serverProtocolVersion: null,
      negotiatedCapabilities: [],
      compatNotice: null
    })
    this.notify(`Opened ${world.manifest.name}`)
  }

  downloadCurrentWorldZip(): void {
    downloadE3dWorldZip(toWorldSnapshot(this.state.world))
    this.notify(`Downloaded ${this.state.world.manifest.name}`)
  }

  async importZipFile(file: File): Promise<void> {
    try {
      const snap = await importE3dWorldZipFile(file)
      this.disconnectCloud()
      const world = fromWorldSnapshot(snap)
      const localWorlds = await listLocalWorlds()
      this.resetNetcodeState(world)
      this.patch({
        mode: "offline",
        world,
        terrainDigest: computeTerrainDigest(world.manifest.seed, world.manifest.generatorVersion),
        localWorlds,
        openPanel: "none",
        kickedReason: null,
        dragActive: false
      })
      this.playCue("unlock_chime")
      this.notify(`Imported ${world.manifest.name}`)
    } catch (err) {
      this.notify(
        `Import failed: ${err instanceof Error ? err.message : String(err)}`,
        "error"
      )
    }
  }

  async shareWorldToCloud(): Promise<void> {
    try {
      const data = await publishWorldApi({
        snapshot: toWorldSnapshot(this.state.world),
        ownerActorId: this.state.identity.actorId,
        ownerName: this.state.identity.displayName,
        ownerPubKey: this.state.identity.pubKey
      })
      const inviteUrl = `${window.location.origin}/j/${data.inviteCode}`
      const inviteQrSvg = renderQrSvg(inviteUrl, 176)
      const nextWorld = fromWorldSnapshot(data.snapshot)
      await saveWorldLocal(data.snapshot)
      this.patch({ world: nextWorld, inviteUrl, inviteQrSvg, openPanel: "share" })
      await this.connectCloudWorld(data.worldId)
      this.notify("World is live. Copy the link to invite friends.")
    } catch {
      this.patch({ mode: "outage_offline" })
      this.notify("Can't reach the server. You're playing offline.", "warn")
    }
  }

  async loadInviteCode(code: string): Promise<void> {
    try {
      const world = await fetchInviteApi(code)
      if (!world) {
        this.notify("Invite not found", "error")
        return
      }
      this.patch({ pendingInvite: { ...world, code }, kickedReason: null })
    } catch {
      this.notify("Can't reach the server. You're still offline.", "warn")
    }
  }

  async submitGuestJoin(
    displayName: string,
    childMode: boolean,
    parentContact?: string,
    classCode?: string
  ): Promise<void> {
    const invite = this.state.pendingInvite
    if (!invite) return
    const identity = await updateGuestDisplayName(displayName.trim() || "Guest")
    this.patch({ identity, childAccountMode: childMode })

    try {
      const { status, ok, body } = await postJoinWorldApi(invite.worldId, {
        actorId: identity.actorId,
        displayName: identity.displayName,
        pubKey: identity.pubKey,
        childMode,
        inviteCode: invite.code,
        ...(parentContact?.trim() ? { parentContact: parentContact.trim() } : {}),
        ...(classCode?.trim() ? { classCode: classCode.trim() } : {})
      })
      if (status === 202 && body.requiresParentApproval && body.request && body.parentApprovalUrl) {
        this.patch({ waitingParentRequest: { request: body.request, parentApprovalUrl: body.parentApprovalUrl } })
        this.listenForParentApproval(body.request)
        return
      }
      if (!ok) {
        this.notify(body.error ?? "Unable to join world", "error")
        return
      }
      if (body.seatTicket) this.seatTicket = body.seatTicket
      this.patch({ pendingInvite: null, waitingParentRequest: null, kickedReason: null })
      window.history.replaceState({}, "", "/")
      await this.connectCloudWorld(invite.worldId)
      const inviteUrl = `${window.location.origin}/j/${invite.code}`
      this.patch({ inviteUrl, inviteQrSvg: renderQrSvg(inviteUrl, 176) })
      this.playCue("unlock_chime")
      this.notify(`Joined ${invite.name}`)
    } catch {
      this.notify("Can't reach the server. Try again.", "error")
    }
  }

  private listenForParentApproval(req: ParentApprovalRequest): void {
    if (this.sse) {
      this.sse.close()
      this.sse = null
    }
    const sse = new EventSource(
      `/api/events?actorId=${encodeURIComponent(req.childActorId)}&requestId=${encodeURIComponent(req.requestId)}`
    )
    this.sse = sse
    sse.addEventListener("parent_approval", (ev) => {
      try {
        const resolved = JSON.parse((ev as MessageEvent).data) as ParentApprovalRequest
        if (resolved.status === "approved") {
          sse.close()
          this.sse = null
          this.playCue("unlock_chime")
          this.notify("Parent approved. Joining now.")
          this.patch({ waitingParentRequest: null, pendingInvite: null })
          window.history.replaceState({}, "", "/")
          void this.connectCloudWorld(resolved.worldId)
        } else if (resolved.status === "denied") {
          sse.close()
          this.sse = null
          this.patch({ waitingParentRequest: null })
          this.notify("Parent declined", "error")
        }
      } catch {
        // ignore
      }
    })
  }

  async loadParentApprovalPage(requestId: string): Promise<void> {
    const res = await fetchParentRequestApi(requestId)
    if (!res.ok) {
      this.notify(
        res.kind === "not_found" ? "Approval link expired or not found" : "Unable to load parent approval request",
        "error"
      )
      return
    }
    this.patch({ parentReviewRequest: res.request })
  }

  async submitParentDecision(
    decision: "approved" | "denied",
    scope: ParentPermissionScope = "one_time_world"
  ): Promise<void> {
    const req = this.state.parentReviewRequest
    if (!req) return
    const data = await postParentDecision(req.requestId, decision, scope)
    if (data.ok && data.request) {
      this.patch({
        parentReviewRequest: data.request,
        parentReviewGrant: data.grant ?? null,
        parentReviewDone:
          decision === "approved"
            ? `Approved. ${req.childName} can join now.`
            : `Declined ${req.childName}'s request.`
      })
    } else {
      this.notify(data.error ?? "Unable to submit parent decision", "error")
    }
  }

  async revokeParentGrant(grantId: string): Promise<void> {
    if (!(await postRevokeParentGrant(grantId))) return
    const cur = this.state.parentReviewGrant
    const matched = cur?.grantId === grantId
    this.patch({
      parentReviewGrant: matched && cur ? { ...cur, revokedAtMs: Date.now() } : cur,
      parentReviewDone: matched ? "Access revoked." : this.state.parentReviewDone
    })
    this.notify("Access revoked", "warn")
    void this.refreshFamilyPermissions()
  }

  async refreshFamilyPermissions(childActorId?: string): Promise<void> {
    const data = await fetchParentAudit(childActorId)
    if (data) this.patch({ familyAudit: data.events, familyGrants: data.grants })
  }

  async refreshLanWorlds(): Promise<void> {
    const lanWorlds = await discoverLanWorlds()
    if (this.state) {
      this.patch({ lanWorlds })
    }
  }

  async hostWorldOnLan(): Promise<void> {
    try {
      const snap = toWorldSnapshot(this.state.world)
      const res = await startLocalLanHost({
        snapshot: snap,
        ownerActorId: this.state.identity.actorId,
        ownerName: this.state.identity.displayName,
        ownerPubKey: this.state.identity.pubKey
      })
      const lanOrigin = new URL(res.lanUrl).origin
      this.patch({
        lanHost: res,
        isLanSession: true,
        inviteUrl: res.lanUrl,
        inviteQrSvg: res.qrSvg,
        openPanel: "share"
      })
      await this.connectWorldEndpoint(res.worldId, res.wsUrl, {
        isLan: true,
        httpOrigin: lanOrigin,
        inviteUrl: res.lanUrl
      })
      void this.refreshLanWorlds()
      this.notify("LAN host live")
    } catch {
      this.notify("LAN host unavailable", "warn")
    }
  }

  async joinLanOrInvite(raw: string): Promise<void> {
    const parsed = parseLanJoinTarget(raw)
    if (!parsed) return
    if (parsed.kind === "invite-code") {
      await this.loadInviteCode(parsed.code)
      return
    }
    const resolved = await resolveLanJoinTarget(raw)
    if (!resolved) {
      this.notify("LAN host not found", "error")
      return
    }
    await this.joinLanWorld(resolved)
  }

  async joinLanWorld(target: {
    readonly worldId: string
    readonly wsUrl: string
    readonly lanUrl?: string | undefined
    readonly worldName?: string | undefined
  }): Promise<void> {
    const httpOrigin = target.lanUrl
      ? new URL(target.lanUrl).origin
      : target.wsUrl.replace(/^ws/i, "http").replace(/\/ws\/.*$/, "")
    const inviteUrl = target.lanUrl ?? httpOrigin
    this.patch({
      isLanSession: true,
      openPanel: "none",
      pendingInvite: null,
      kickedReason: null,
      inviteUrl,
      inviteQrSvg: renderQrSvg(inviteUrl, 176)
    })
    await this.connectWorldEndpoint(target.worldId, target.wsUrl, {
      isLan: true,
      httpOrigin,
      inviteUrl
    })
    this.playCue("unlock_chime")
    this.notify(`Joined ${target.worldName ?? "LAN world"}`)
  }

  async promoteLanToCloud(): Promise<void> {
    try {
      const snap = toWorldSnapshot(this.state.world)
      const prevLanHost = this.state.lanHost
      const promoted = await promoteLanWorldToCloud({
        snapshot: snap,
        lanOrigin: this.activeHttpOrigin ?? undefined,
        worldId: snap.manifest.worldId,
        ownerActorId: this.state.identity.actorId,
        ownerName: this.state.identity.displayName,
        ownerPubKey: this.state.identity.pubKey
      })
      if (prevLanHost) {
        void stopLocalLanHost(prevLanHost.worldId)
      }
      const nextWorld = fromWorldSnapshot(promoted.snapshot)
      await saveWorldLocal(promoted.snapshot)
      this.patch({
        world: nextWorld,
        lanHost: null,
        isLanSession: false,
        inviteUrl: promoted.inviteUrl,
        inviteQrSvg: promoted.qrSvg,
        openPanel: "share"
      })
      await this.connectCloudWorld(promoted.worldId)
      this.notify("Moved to cloud")
    } catch {
      this.notify("Cloud server unreachable", "warn")
    }
  }

  async connectCloudWorld(worldId: string): Promise<void> {
    const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:"
    const wsUrl = `${wsProto}//${window.location.host}/ws/${encodeURIComponent(worldId)}`
    await this.connectWorldEndpoint(worldId, wsUrl, {
      isLan: false,
      httpOrigin: null,
      inviteUrl: null
    })
  }

  private async connectWorldEndpoint(
    worldId: string,
    wsUrl: string,
    opts: {
      readonly isLan: boolean
      readonly httpOrigin: string | null
      readonly inviteUrl: string | null
    }
  ): Promise<void> {
    this.disconnectCloud()
    this.manualDisconnect = false
    this.activeHttpOrigin = opts.httpOrigin
    this.activeInviteUrlOverride = opts.inviteUrl
    this.patch({ mode: "connecting", isLanSession: opts.isLan, kickedReason: null })

    const openSocket = (isReconnect: boolean) => {
      const ws = new WebSocket(wsUrl)
      this.ws = ws

      ws.onopen = () => {
        if (isReconnect && this.resumeToken) {
          ws.send(
            JSON.stringify({
              type: "Resume",
              worldId,
              actorId: this.state.identity.actorId,
              resumeToken: this.resumeToken,
              sessionGen: this.sessionGen,
              protocolVersion: CURRENT_PROTOCOL_VERSION,
              capabilities: [...PROTOCOL_CAPABILITIES]
            })
          )
        } else {
          ws.send(
            JSON.stringify({
              type: "Hello",
              worldId,
              actorId: this.state.identity.actorId,
              displayName: this.state.identity.displayName,
              pubKey: this.state.identity.pubKey,
              protocolVersion: CURRENT_PROTOCOL_VERSION,
              capabilities: [...PROTOCOL_CAPABILITIES],
              ...(this.seatTicket ? { seatTicket: this.seatTicket } : {})
            })
          )
        }
      }

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as ServerWireMessage
          this.handleServerMessage(msg)
        } catch {
          // ignore
        }
      }

      ws.onclose = () => {
        if (this.ws !== ws) return
        this.ws = null
        if (this.manualDisconnect || this.state.kickedReason) {
          return
        }
        this.patch({ mode: "reconnecting" })
        this.reconnectTimer = setTimeout(() => {
          openSocket(true)
        }, 1200)
      }
    }

    openSocket(false)
  }

  disconnectCloud(): void {
    this.manualDisconnect = true
    this.activeHttpOrigin = null
    this.activeInviteUrlOverride = null
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      try {
        this.ws.close(1000, "switch world")
      } catch {
        // ignore
      }
      this.ws = null
    }
    this.resumeToken = null
    this.sessionGen = 0
  }

  simulateDropAndRejoin(): void {
    if (!this.ws) return
    this.notify("Connection dropped for a test. Rejoining.", "warn")
    this.ws.close(4000, "simulated drop")
  }

  private resetNetcodeState(world: WorldSimState): void {
    this.authoritativeWorld = world
    this.prediction.reset(world.players[this.state.identity.actorId] ?? null)
    this.remoteInterpolation.clear()
    this.optimisticPieces.clear()
    this.lastSentYaw = 0
  }

  private projectWorldWithLocalPrediction(baseWorld: WorldSimState): WorldSimState {
    const withOptimistic = this.optimisticPieces.applyToWorld(baseWorld)
    const selfId = this.state.identity.actorId
    const predictedSelf = this.prediction.getPredictedState()
    if (!predictedSelf || predictedSelf.actorId !== selfId || !withOptimistic.players[selfId]) {
      return withOptimistic
    }
    return {
      ...withOptimistic,
      players: {
        ...withOptimistic.players,
        [selfId]: {
          ...withOptimistic.players[selfId]!,
          x: predictedSelf.x,
          y: predictedSelf.y,
          z: predictedSelf.z,
          vx: predictedSelf.vx,
          vy: predictedSelf.vy,
          vz: predictedSelf.vz,
          yaw: predictedSelf.yaw,
          grounded: predictedSelf.grounded
        }
      }
    }
  }

  getRenderWorld(dtSec: number, nowMs = performance.now()): WorldSimState {
    this.prediction.decayError(dtSec)
    const world = this.state.world
    if (this.state.mode !== "online" && this.state.mode !== "reconnecting") {
      return world
    }
    const selfId = this.state.identity.actorId
    const nextPlayers: Record<string, PlayerState> = { ...world.players }
    let changed = false

    const visualSelf = this.prediction.getVisualState(world.players[selfId])
    if (visualSelf && world.players[selfId]) {
      nextPlayers[selfId] = {
        ...world.players[selfId]!,
        x: visualSelf.x,
        y: visualSelf.y,
        z: visualSelf.z,
        yaw: visualSelf.yaw
      }
      changed = true
    }

    for (const actorId of Object.keys(world.players)) {
      if (actorId === selfId) continue
      const interp = this.remoteInterpolation.sample(actorId, nowMs)
      if (interp) {
        nextPlayers[actorId] = interp
        changed = true
      }
    }

    return changed ? { ...world, players: nextPlayers } : world
  }

  private handleServerMessage(msg: ServerWireMessage): void {
    const selfId = this.state.identity.actorId
    switch (msg.type) {
      case "Welcome": {
        this.resumeToken = msg.resumeToken
        this.sessionGen = msg.sessionGen
        if (!msg.resumed) {
          this.inputSeq = 0
        }
        const nextWorld = fromWorldSnapshot(msg.snapshot)
        this.authoritativeWorld = nextWorld
        this.optimisticPieces.clear()
        this.prediction.reset(nextWorld.players[selfId] ?? null)
        this.remoteInterpolation.clear()
        this.remoteInterpolation.pushBatch(
          Object.values(nextWorld.players),
          performance.now(),
          nextWorld.tick,
          selfId
        )
        const inviteUrl =
          this.activeInviteUrlOverride ?? `${window.location.origin}/j/${nextWorld.manifest.inviteCode}`
        const negotiatedProtocolVersion = msg.protocolVersion ?? 1
        const serverProtocolVersion = msg.serverProtocolVersion ?? negotiatedProtocolVersion
        const negotiatedCapabilities = msg.capabilities ?? []
        const compatNotice = msg.compatNotice ?? null
        void saveWorldLocal(toWorldSnapshot(nextWorld))
        this.patch({
          mode: "online",
          world: nextWorld,
          terrainDigest: computeTerrainDigest(nextWorld.manifest.seed, nextWorld.manifest.generatorVersion),
          inviteUrl,
          inviteQrSvg: renderQrSvg(inviteUrl, 176),
          lockBanner: null,
          negotiatedProtocolVersion,
          serverProtocolVersion,
          negotiatedCapabilities,
          compatNotice
        })
        if (compatNotice) {
          this.notify(compatNotice, "warn")
        } else if (msg.resumed) {
          this.notify("Rejoined", "info")
        }
        void this.reconcilePendingOutageEdits()
        break
      }
      case "SnapshotSync": {
        const authWorld = fromWorldSnapshot(msg.snapshot)
        this.authoritativeWorld = authWorld
        this.optimisticPieces.reconcileWithAuthoritative(authWorld.pieces)
        const withOptimistic = this.optimisticPieces.applyToWorld(authWorld)
        const authSelf = authWorld.players[selfId]
        let projected = withOptimistic
        if (authSelf) {
          const reconciled = this.prediction.reconcile(
            withOptimistic,
            authSelf,
            authSelf.lastProcessedSeq,
            this.state.contentPack
          )
          projected = {
            ...withOptimistic,
            players: {
              ...withOptimistic.players,
              [selfId]: reconciled.state
            }
          }
        }
        this.remoteInterpolation.pushBatch(
          Object.values(authWorld.players),
          performance.now(),
          authWorld.tick,
          selfId
        )
        this.remoteInterpolation.pruneMissing(new Set(Object.keys(authWorld.players)))
        void saveWorldLocal(toWorldSnapshot(authWorld))
        this.patch({
          world: projected,
          terrainDigest: computeTerrainDigest(authWorld.manifest.seed, authWorld.manifest.generatorVersion),
          targetedPieceId: this.findNearestPieceId(projected, selfId)
        })
        if (msg.audioCue) this.playCue(msg.audioCue)
        if (msg.notice) this.notify(msg.notice)
        break
      }
      case "PlayerStates": {
        const nowMs = performance.now()
        const authBase = this.authoritativeWorld ?? this.state.world
        const authPlayers = { ...authBase.players }
        for (const p of msg.players) {
          authPlayers[p.actorId] = p
        }
        this.authoritativeWorld = {
          ...authBase,
          tick: msg.tick,
          players: authPlayers
        }

        this.remoteInterpolation.pushBatch(msg.players, nowMs, msg.tick, selfId)

        const players = { ...this.state.world.players }
        for (const p of msg.players) {
          if (p.actorId === selfId) {
            const ackedSeq = msg.ackedSeqByActor?.[selfId] ?? p.lastProcessedSeq
            const reconciled = this.prediction.reconcile(
              this.state.world,
              p,
              ackedSeq,
              this.state.contentPack
            )
            players[selfId] = reconciled.state
          } else {
            players[p.actorId] = p
          }
        }
        this.patch({
          world: {
            ...this.state.world,
            tick: msg.tick,
            players
          }
        })
        break
      }
      case "CommandResult": {
        const resolution = this.optimisticPieces.resolveCommand(msg.commandId, msg.ok)
        if (resolution.rolledBack && this.authoritativeWorld) {
          const projected = this.projectWorldWithLocalPrediction(this.authoritativeWorld)
          this.patch({
            world: projected,
            targetedPieceId: this.findNearestPieceId(projected, selfId)
          })
        }
        if (!msg.ok && msg.reason) {
          this.playCue(msg.audioCue ?? "protected_buzz")
          this.notify(msg.reason, "error")
        } else if (msg.undoCount && msg.undoCount > 0) {
          this.notify(`Undid ${msg.undoCount} actions`)
        }
        break
      }
      case "AuditResult": {
        this.patch({ inspectEntries: msg.entries })
        break
      }
      case "LockCountdown": {
        this.playCue("lock_alarm")
        this.patch({ lockBanner: msg.message })
        this.notify(msg.message, "warn")
        break
      }
      case "Kicked": {
        this.manualDisconnect = true
        this.playCue("lock_alarm")
        this.patch({
          mode: "offline",
          kickedReason: msg.reason,
          lockBanner: msg.reason
        })
        this.notify(msg.reason, "error")
        break
      }
      case "StreamChat": {
        this.patch({
          world: {
            ...this.state.world,
            streamChat: [...this.state.world.streamChat.slice(-49), msg.message]
          }
        })
        break
      }
      default:
        break
    }
  }

  stepInput(dtSec: number, moveX: number, moveZ: number, jump: boolean, yaw: number, pitch: number): void {
    const actorId = this.state.identity.actorId
    const isOnline = this.ws !== null && this.ws.readyState === WebSocket.OPEN
    const steps = this.clock.advance(dtSec, (tick, fixedDt) => {
      if (isOnline) {
        const me = this.prediction.getPredictedState() ?? this.state.world.players[actorId]
        if (!me) return
        const activeMotion =
          moveX !== 0 ||
          moveZ !== 0 ||
          jump ||
          !me.grounded ||
          me.vx !== 0 ||
          me.vy !== 0 ||
          me.vz !== 0 ||
          Math.abs(yaw - this.lastSentYaw) > 1e-4

        if (!activeMotion && tick % 4 !== 0) return

        const frame: InputFrame = {
          tick,
          actorId,
          seq: ++this.inputSeq,
          moveX,
          moveZ,
          jump,
          yaw,
          pitch
        }
        if (jump && me.grounded) {
          this.playCue("jump")
        }
        const predictedMe = this.prediction.predictInput(
          this.state.world,
          me,
          frame,
          fixedDt,
          this.state.contentPack
        )
        const nextWorld: WorldSimState = {
          ...this.state.world,
          players: {
            ...this.state.world.players,
            [actorId]: predictedMe
          }
        }
        this.state = {
          ...this.state,
          world: nextWorld,
          targetedPieceId: this.findNearestPieceId(nextWorld, actorId)
        }
        this.lastSentYaw = yaw
        this.ws!.send(JSON.stringify({ type: "Input", frame }))
        return
      }

      const frame: InputFrame = {
        tick,
        actorId,
        seq: ++this.inputSeq,
        moveX,
        moveZ,
        jump,
        yaw,
        pitch
      }
      if (jump && this.state.world.players[actorId]?.grounded) {
        this.playCue("jump")
      }
      const nextWorld = stepWorldTick(this.state.world, tick, fixedDt, [frame], this.state.contentPack)
      this.state = {
        ...this.state,
        world: nextWorld,
        targetedPieceId: this.findNearestPieceId(nextWorld, actorId)
      }
    })
    if (steps.ticks > 0 && this.clock.tick % 4 === 0) {
      this.emit()
    }
  }

  private findNearestPieceId(world: WorldSimState, actorId: string): string | null {
    const me = world.players[actorId]
    if (!me) return null
    let bestId: string | null = null
    let bestDist = 4.6
    for (const p of Object.values(world.pieces)) {
      const d = Math.hypot(p.x - me.x, p.z - me.z)
      if (d < bestDist) {
        bestDist = d
        bestId = p.id
      }
    }
    return bestId
  }

  dispatchCommand(cmd: WorldCommand): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      if (cmd.kind === "PlacePiece") {
        this.optimisticPieces.trackPlace(this.state.world, cmd)
        const base = this.authoritativeWorld ?? this.state.world
        const projected = this.projectWorldWithLocalPrediction(base)
        this.patch({
          world: projected,
          targetedPieceId: this.findNearestPieceId(projected, this.state.identity.actorId)
        })
      } else if (cmd.kind === "BreakPiece") {
        if (this.optimisticPieces.trackBreak(this.state.world, cmd)) {
          const base = this.authoritativeWorld ?? this.state.world
          const projected = this.projectWorldWithLocalPrediction(base)
          this.patch({
            world: projected,
            targetedPieceId: this.findNearestPieceId(projected, this.state.identity.actorId)
          })
        }
      }
      this.ws.send(JSON.stringify({ type: "Command", command: cmd }))
      return
    }
    const outcome = applyWorldCommand(this.state.world, cmd, this.state.contentPack)
    if (!outcome.ok) {
      this.playCue(outcome.audioCue ?? "protected_buzz")
      this.notify(outcome.reason ?? "Action blocked", "error")
      return
    }
    if (this.state.mode === "outage_offline" || this.state.mode === "reconnecting") {
      const baseRev = this.authoritativeWorld?.manifest.worldRev ?? this.state.world.manifest.worldRev
      void this.outageSync.recordOfflineCommand(this.state.world.manifest.worldId, baseRev, cmd)
    }
    if (outcome.audioCue) this.playCue(outcome.audioCue)
    const snap = toWorldSnapshot(outcome.state)
    void saveWorldLocal(snap).then(async () => {
      const localWorlds = await listLocalWorlds()
      this.patch({ localWorlds })
    })
    this.patch({
      world: outcome.state,
      targetedPieceId: this.findNearestPieceId(outcome.state, this.state.identity.actorId)
    })
    if (outcome.auditEntry) {
      this.notify(outcome.auditEntry.summary)
    }
  }

  selectSlot(index: number): void {
    const safe = Math.max(0, Math.min(BUILD_HOTBAR.length - 1, index))
    this.patch({ selectedSlot: safe })
  }

  placeSelectedPiece(yaw: number): void {
    const slot = BUILD_HOTBAR[this.state.selectedSlot] ?? BUILD_HOTBAR[0]!
    const me = this.state.world.players[this.state.identity.actorId]
    const baseX = me?.x ?? 0
    const baseZ = me?.z ?? 3
    const dist = 2.6
    const x = Math.round((baseX - Math.sin(yaw) * dist) * 2) / 2
    const z = Math.round((baseZ - Math.cos(yaw) * dist) * 2) / 2

    this.dispatchCommand({
      kind: "PlacePiece",
      commandId: randomId("cmd"),
      actorId: this.state.identity.actorId,
      actorName: this.state.identity.displayName,
      wallTimeMs: Date.now(),
      pieceId: randomId(slot.kind),
      pieceKind: slot.kind,
      x,
      z,
      rotY: yaw,
      lockedChest: slot.kind === "chest"
    })
  }

  breakTargetedPiece(): void {
    const targetId = this.state.targetedPieceId
    if (!targetId) {
      this.notify("Walk near a block or chest to break it", "warn")
      return
    }
    this.dispatchCommand({
      kind: "BreakPiece",
      commandId: randomId("cmd"),
      actorId: this.state.identity.actorId,
      actorName: this.state.identity.displayName,
      wallTimeMs: Date.now(),
      pieceId: targetId
    })
  }

  openNearestChest(): void {
    const targetId = this.state.targetedPieceId
    if (targetId && this.state.world.chests[targetId]) {
      this.patch({ activeChestId: targetId, openPanel: "chest" })
      return
    }
    const firstChest = Object.keys(this.state.world.chests)[0]
    if (firstChest) {
      this.patch({ activeChestId: firstChest, openPanel: "chest" })
      return
    }
    this.notify("No chest yet. Press 3, then Place.", "warn")
  }

  async inspectTarget(targetId?: string | null): Promise<void> {
    const id = targetId ?? this.state.targetedPieceId ?? undefined
    this.patch({ openPanel: "inspect", inspectedTargetId: id ?? null })

    if (this.state.mode === "online") {
      const entries = await fetchAuditApi(this.activeHttpOrigin ?? "", this.state.world.manifest.worldId, id)
      if (entries) {
        this.patch({ inspectEntries: entries })
        return
      }
    }
    const localEntries = queryAuditLog(this.state.world, { targetId: id, limit: 50 })
    this.patch({ inspectEntries: localEntries })
  }

  private cmdMeta() {
    return {
      commandId: randomId("cmd"),
      actorId: this.state.identity.actorId,
      actorName: this.state.identity.displayName,
      wallTimeMs: Date.now()
    }
  }

  chestPut(pieceId: string, itemId: string, itemName: string, qty = 1): void {
    this.dispatchCommand({ kind: "ChestPut", ...this.cmdMeta(), pieceId, itemId, itemName, qty })
  }

  chestTake(pieceId: string, itemId: string, qty = 1): void {
    this.dispatchCommand({ kind: "ChestTake", ...this.cmdMeta(), pieceId, itemId, qty })
  }

  chestToggleLock(pieceId: string, locked: boolean): void {
    this.dispatchCommand({ kind: "ChestToggleLock", ...this.cmdMeta(), pieceId, locked })
  }

  setMemberRole(targetActorId: string, role: Role): void {
    this.dispatchCommand({ kind: "SetRole", ...this.cmdMeta(), targetActorId, role })
  }

  banAndUndoActor(targetActorId: string, windowMinutes = 10): void {
    this.dispatchCommand({
      kind: "BanActor",
      ...this.cmdMeta(),
      targetActorId,
      reason: "Banned by world moderator",
      undoWindowMs: windowMinutes * 60 * 1000
    })
  }

  createProtectedClaimAroundMe(label: string): void {
    const me = this.state.world.players[this.state.identity.actorId]
    const cx = me?.x ?? 0
    const cz = me?.z ?? 0
    this.dispatchCommand({
      kind: "CreateClaim",
      ...this.cmdMeta(),
      claimId: randomId("claim"),
      label: label.trim() || `${this.state.identity.displayName}'s Safe Zone`,
      x0: cx - 5,
      y0: -10,
      z0: cz - 5,
      x1: cx + 5,
      y1: 20,
      z1: cz + 5,
      noBreak: true,
      noPlace: true,
      noChestLoot: true,
      allowedActors: []
    })
  }

  toggleWorldLock(): void {
    this.setAccessState(this.state.world.manifest.accessState === "locked" ? "open" : "locked")
  }

  setAccessState(accessState: AccessState): void {
    this.dispatchCommand({
      kind: "SetAccessState",
      ...this.cmdMeta(),
      accessState,
      kickNonOwners: accessState === "locked"
    })
  }

  setWorldSchedule(schedule: WorldSchedule, activateScheduledAccess = true): void {
    this.dispatchCommand({ kind: "SetWorldSchedule", ...this.cmdMeta(), schedule, activateScheduledAccess })
  }

  getScheduleEvaluation(nowMs = Date.now()): ScheduleEvaluation | null {
    const schedule = this.state.world.manifest.schedule
    return schedule ? evaluateWorldSchedule(schedule, nowMs) : null
  }

  setAccessGate(accessGate: AccessGatePolicy): void {
    this.dispatchCommand({ kind: "SetAccessGate", ...this.cmdMeta(), accessGate, kickIneligible: true })
  }

  async rotateClassJoinCode(): Promise<void> {
    const { world, identity, mode } = this.state
    if (mode === "online") {
      if (await postClassCodeActionApi(world.manifest.worldId, "rotate", identity.actorId, identity.displayName)) {
        this.notify("New class code ready")
      }
      return
    }
    const base = world.manifest.accessGate ?? DEFAULT_ACCESS_GATE_POLICY
    const classCode = Math.random().toString(36).slice(2, 8).toUpperCase()
    this.setAccessGate({ ...base, mode: "classroom_roster", provider: "google_classroom", classCode, classCodeExpiresAtMs: Date.now() + 3600_000, allowGuestSeats: true })
  }

  async endClassroomSession(): Promise<void> {
    const { world, identity, mode } = this.state
    if (mode === "online") {
      if (await postClassCodeActionApi(world.manifest.worldId, "end", identity.actorId, identity.displayName)) {
        this.notify("Class ended")
      }
      return
    }
    const base = world.manifest.accessGate ?? DEFAULT_ACCESS_GATE_POLICY
    this.setAccessGate({
      mode: "classroom_roster",
      ...(base.provider ? { provider: base.provider } : {}),
      ...(base.channelOrCourseId ? { channelOrCourseId: base.channelOrCourseId } : {}),
      allowedHandles: [...base.allowedHandles],
      allowGuestSeats: false,
      revokedActorIds: [...base.revokedActorIds]
    })
  }

  toggleModPack(): void {
    const pack = this.state.contentPack
    const modPackId =
      this.state.world.manifest.modPackId === pack.alternateModPackId
        ? pack.defaultModPackId
        : pack.alternateModPackId
    this.dispatchCommand({ kind: "SetModPack", ...this.cmdMeta(), modPackId })
  }

  toggleTriggersPaused(): void {
    this.dispatchCommand({
      kind: "SetTriggersPaused",
      ...this.cmdMeta(),
      paused: !this.state.world.manifest.triggersPaused
    })
  }

  async sendDemoStreamChat(sender: string, text: string): Promise<void> {
    const cleanText = text.trim()
    if (!cleanText) return
    if (this.state.mode === "online") {
      const apiRes = await postDemoStreamChatApi(
        this.state.world.manifest.worldId,
        this.state.twitchChannel ?? "gamebuilder_live",
        sender,
        cleanText
      )
      if (apiRes) {
        if (!apiRes.ok && apiRes.reason) this.notify(apiRes.reason, "warn")
        return
      }
    }
    const lower = cleanText.toLowerCase()
    const trigger = (["!drop", "!lowgrav", "!night", "!solar"] as const).find(
      (t) => lower === t || lower.startsWith(`${t} `)
    )
    if (trigger) {
      this.dispatchCommand({
        kind: "TriggerStreamEvent",
        commandId: randomId("sc"),
        actorId: `stream:${sender}`,
        actorName: sender || "MarsViewer",
        wallTimeMs: Date.now(),
        source: "demo",
        channel: "offline_demo",
        sender: sender || "MarsViewer",
        badge: "SUB",
        text: cleanText,
        trigger
      })
    } else {
      this.patch({
        world: {
          ...this.state.world,
          streamChat: [
            ...this.state.world.streamChat.slice(-49),
            {
              id: randomId("msg"),
              source: "demo",
              channel: "offline_demo",
              sender: sender || "MarsViewer",
              badge: "SUB",
              text: cleanText,
              wallTimeMs: Date.now()
            }
          ]
        }
      })
    }
  }

  async connectTwitch(channel: string): Promise<void> {
    if (this.state.mode !== "online") {
      this.notify("Share the world first to link Twitch", "warn")
      return
    }
    const data = await postConnectTwitchApi(this.state.world.manifest.worldId, channel)
    if (data) {
      this.patch({ twitchChannel: data.channel })
      this.notify(data.connected ? `Linked Twitch channel ${data.channel}` : "Twitch unlinked")
    }
  }

  setPanel(panel: HudPanelId): void {
    const next = this.state.openPanel === panel ? "none" : panel
    this.patch({ openPanel: next })
    if (next === "inspect") {
      void this.inspectTarget(this.state.targetedPieceId)
      void this.refreshBackups()
    } else if (next === "worlds") {
      void this.refreshLanWorlds()
    } else if (next === "share") {
      void this.refreshFamilyPermissions()
    }
  }

  async refreshBackups(): Promise<void> {
    this.patch({ worldBackups: await fetchWorldBackups(this.state.world.manifest.worldId) })
  }
  async createManualBackup(): Promise<void> {
    const res = await saveOrSyncWorldBackup({ mode: this.state.mode, snapshot: toWorldSnapshot(this.state.world), actorId: this.state.identity.actorId, actorName: this.state.identity.displayName })
    this.notify(res.message, res.ok ? "info" : "warn")
    if (res.ok) await this.refreshBackups()
  }
  async restoreBackup(backupId: string, cloneAsNewWorld = false): Promise<void> {
    const res = await restoreWorldBackup(this.state.world.manifest.worldId, { backupId, actorId: this.state.identity.actorId, actorName: this.state.identity.displayName, cloneAsNewWorld })
    if (!res.ok) return this.notify(res.error ?? "Restore failed", "error")
    if (res.snapshot) { await saveWorldLocal(res.snapshot); this.patch({ localWorlds: await listLocalWorlds() }) }
    this.notify(cloneAsNewWorld ? "Cloned backup to new world" : "Backup restored"); await this.refreshBackups()
  }

  dismissKicked(): void {
    this.patch({ kickedReason: null })
  }

  private async applySyncedSnapshot(snapshot: WorldSnapshot): Promise<void> {
    const world = fromWorldSnapshot(snapshot)
    this.authoritativeWorld = world
    await saveWorldLocal(snapshot)
    this.patch({ world })
  }

  reconcilePendingOutageEdits(): Promise<void> {
    return this.outageSync.syncSessionOnReconnect({
      origin: this.activeHttpOrigin ?? "", worldId: this.state.world.manifest.worldId,
      actorId: this.state.identity.actorId, actorName: this.state.identity.displayName,
      onSnapshot: (snap) => this.applySyncedSnapshot(snap), notify: (t, tone) => this.notify(t, tone)
    })
  }

  resolveOutageConflict(choice: "use_server" | "fork_copy"): Promise<void> {
    return this.outageSync.resolveSessionConflict(choice, {
      origin: this.activeHttpOrigin ?? "", actorId: this.state.identity.actorId,
      actorName: this.state.identity.displayName,
      onSnapshot: (snap) => this.applySyncedSnapshot(snap), notify: (t, tone) => this.notify(t, tone)
    })
  }

  selectModPack(modPackId: string): void {
    this.dispatchCommand({ kind: "SetModPack", ...this.cmdMeta(), modPackId })
  }

  applyCustomContentSnapshot(snapshot: WorldSnapshot, notice?: string): void {
    this.patch({ world: fromWorldSnapshot(snapshot) })
    if (notice) this.notify(notice)
  }

  getActiveMod() {
    return getModPack(
      this.state.world.manifest.modPackId,
      this.state.contentPack,
      this.state.world.manifest.customModPacks
    )
  }

  /** Closes active WebSocket & SSE streams cleanly for scoped Effect teardown (#14509). */
  dispose(): void {
    try {
      this.sse?.close()
    } catch {
      // ignore closed EventSource
    }
    this.sse = null
    try {
      this.ws?.close(1000, "session_disposed")
    } catch {
      // ignore closed WebSocket
    }
    this.ws = null
  }
}

export class GameBuilderClientSessionService extends Context.Service<
  GameBuilderClientSessionService,
  GameBuilderClientSession
>()("@openagentsinc/gamebuilder/GameBuilderClientSessionService") {}

export const makeGameBuilderClientSessionLayer = (
  session?: GameBuilderClientSession
): Layer.Layer<GameBuilderClientSessionService> =>
  Layer.effect(
    GameBuilderClientSessionService,
    Effect.acquireRelease(
      Effect.sync(() => session ?? new GameBuilderClientSession()),
      (client) =>
        Effect.sync(() => {
          client.dispose()
        })
    )
  )
