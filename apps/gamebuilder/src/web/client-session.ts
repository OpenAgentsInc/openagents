/**
 * Unified Client Session Manager powering both Offline Solo (`MemoryTransport` + IndexedDB)
 * and Online Cloud Run (`WebSocket` + auto-reconnect `ResumeToken` + SSE Parent Unlock +
 * 4-Bus Web Audio with Streamer Safe Mode + dynamic runtime `WorldContentPack`).
 */

import { Effect, Schema } from "effect"
import {
  FixedClock,
  createWebAudioService,
  type AudioEngineService,
  type InputFrame
} from "@openagentsinc/effect-3d"
import {
  DEFAULT_CONTENT_PACK,
  WorldContentPackSchema,
  applyWorldCommand,
  computeTerrainDigest,
  createWorldState,
  fromWorldSnapshot,
  getModPack,
  queryAuditLog,
  renderQrSvg,
  stepWorldTick,
  toWorldSnapshot,
  type AuditEntry,
  type ParentApprovalRequest,
  type PieceKind,
  type Role,
  type ServerWireMessage,
  type WorldCommand,
  type WorldContentPack,
  type WorldSimState,
  type WorldSnapshot
} from "@openagentsinc/worlds"
import {
  downloadE3dWorldZip,
  getOrCreateGuestIdentity,
  importE3dWorldZipFile,
  listLocalWorlds,
  loadLastLocalWorld,
  loadWorldLocal,
  saveWorldLocal,
  updateGuestDisplayName,
  type GuestDeviceIdentity,
  type StoredLocalWorld
} from "./storage.ts"
import type { RendererStatus } from "./renderer.ts"

export type HudPanelId =
  | "none"
  | "worlds"
  | "share"
  | "inspect"
  | "chest"
  | "mods_stream"

export type ConnectionMode = "offline" | "connecting" | "online" | "reconnecting" | "outage_offline"

export interface ToastNotice {
  readonly id: number
  readonly text: string
  readonly tone: "info" | "warn" | "error"
}

export interface PendingInviteInfo {
  readonly code: string
  readonly worldId: string
  readonly name: string
  readonly seed: string
  readonly ownerName: string
  readonly accessState: string
}

export interface ClientUiViewState {
  readonly contentPack: WorldContentPack
  readonly identity: GuestDeviceIdentity
  readonly mode: ConnectionMode
  readonly world: WorldSimState
  readonly terrainDigest: string
  readonly selectedSlot: number
  readonly targetedPieceId: string | null
  readonly openPanel: HudPanelId
  readonly inspectedTargetId: string | null
  readonly inspectEntries: ReadonlyArray<AuditEntry>
  readonly activeChestId: string | null
  readonly localWorlds: ReadonlyArray<StoredLocalWorld>
  readonly inviteUrl: string | null
  readonly inviteQrSvg: string | null
  readonly twitchChannel: string | null
  readonly streamerSafeMode: boolean
  readonly musicPlaying: boolean
  readonly rendererStatus: RendererStatus
  readonly toast: ToastNotice | null
  readonly lockBanner: string | null
  readonly dragActive: boolean
  readonly pendingInvite: PendingInviteInfo | null
  readonly childAccountMode: boolean
  readonly waitingParentRequest: {
    readonly request: ParentApprovalRequest
    readonly parentApprovalUrl: string
  } | null
  readonly parentReviewRequest: ParentApprovalRequest | null
  readonly parentReviewDone: string | null
  readonly kickedReason: string | null
}

export const BUILD_HOTBAR: ReadonlyArray<{ readonly kind: PieceKind; readonly label: string }> = [
  { kind: "hab_wall", label: "1 Hab Wall" },
  { kind: "solar_panel", label: "2 Solar" },
  { kind: "chest", label: "3 Chest" },
  { kind: "beacon", label: "4 Beacon" },
  { kind: "bridge", label: "5 Bridge" },
  { kind: "battery_pedestal", label: "6 Battery" }
]

const randomId = (prefix: string): string => {
  const bytes = new Uint8Array(5)
  crypto.getRandomValues(bytes)
  return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`
}

export const fetchRuntimeContentPack = async (): Promise<WorldContentPack> => {
  try {
    const res = await fetch("/api/content-pack", { signal: AbortSignal.timeout(2500) })
    if (!res.ok) return DEFAULT_CONTENT_PACK
    const data = (await res.json()) as { contentPack?: unknown }
    if (!data.contentPack) return DEFAULT_CONTENT_PACK
    return Schema.decodeUnknownSync(WorldContentPackSchema)(data.contentPack)
  } catch {
    return DEFAULT_CONTENT_PACK
  }
}

export class GameBuilderClientSession {
  readonly audio: AudioEngineService
  readonly clock = new FixedClock({ hz: 30 })

  private listeners = new Set<(state: ClientUiViewState) => void>()
  private ws: WebSocket | null = null
  private sse: EventSource | null = null
  private resumeToken: string | null = null
  private sessionGen = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private toastTimer: ReturnType<typeof setTimeout> | null = null
  private toastSeq = 0
  private inputSeq = 0
  private manualDisconnect = false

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

    document.title = `${contentPack.brandTitle} — Effect-3D`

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
      parentReviewDone: null,
      kickedReason: null
    }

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
  }

  toggleMusic(): void {
    if (this.state.musicPlaying) {
      Effect.runSync(this.audio.stopAmbientLoop())
      this.patch({ musicPlaying: false })
    } else {
      Effect.runSync(this.audio.startAmbientLoop())
      this.patch({ musicPlaying: true })
      this.notify("Playing OpenAgents copyright-safe procedural synth stem")
    }
  }

  toggleStreamerSafeMode(): void {
    const next = !this.state.streamerSafeMode
    Effect.runSync(this.audio.setStreamerSafeMode(next))
    this.patch({ streamerSafeMode: next })
    this.notify(
      next
        ? "Streamer Safe Mode ON — unverified mod audio blocked"
        : "Streamer Safe Mode OFF — all audio buses unrestricted",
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
      this.notify("Blocked unverified mod track (Streamer Safe Mode active!)", "warn")
    } else {
      this.notify("Unverified mod audio played (Streamer Safe Mode is OFF)", "info")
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
    this.patch({
      mode: "offline",
      world,
      terrainDigest: computeTerrainDigest(world.manifest.seed, world.manifest.generatorVersion),
      localWorlds,
      inviteUrl: null,
      inviteQrSvg: null,
      openPanel: "none",
      kickedReason: null,
      lockBanner: null
    })
    this.playCue("unlock_chime")
    this.notify(
      starterTemplateId
        ? `Cloned Starter World "${world.manifest.name}"`
        : `Created offline world with seed "${world.manifest.seed}"`
    )
  }

  async openLocalWorld(worldId: string): Promise<void> {
    const snap = await loadWorldLocal(worldId)
    if (!snap) return
    this.disconnectCloud()
    const world = fromWorldSnapshot(snap)
    this.patch({
      mode: "offline",
      world,
      terrainDigest: computeTerrainDigest(world.manifest.seed, world.manifest.generatorVersion),
      openPanel: "none",
      inviteUrl: null,
      inviteQrSvg: null,
      kickedReason: null
    })
    this.notify(`Loaded offline world "${world.manifest.name}"`)
  }

  downloadCurrentWorldZip(): void {
    downloadE3dWorldZip(toWorldSnapshot(this.state.world))
    this.notify(`Downloaded ${this.state.world.manifest.name}.e3dworld.zip`)
  }

  async importZipFile(file: File): Promise<void> {
    try {
      const snap = await importE3dWorldZipFile(file)
      this.disconnectCloud()
      const world = fromWorldSnapshot(snap)
      const localWorlds = await listLocalWorlds()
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
      this.notify(`Imported "${world.manifest.name}" from .e3dworld.zip (playing offline!)`)
    } catch (err) {
      this.notify(
        `Zip import failed: ${err instanceof Error ? err.message : String(err)}`,
        "error"
      )
    }
  }

  async shareWorldToCloud(): Promise<void> {
    try {
      const snap = toWorldSnapshot(this.state.world)
      const res = await fetch("/api/worlds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          snapshot: snap,
          ownerActorId: this.state.identity.actorId,
          ownerName: this.state.identity.displayName,
          ownerPubKey: this.state.identity.pubKey
        }),
        signal: AbortSignal.timeout(8000)
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = (await res.json()) as {
        worldId: string
        inviteCode: string
        inviteUrl: string
        snapshot: WorldSnapshot
      }

      const inviteUrl = `${window.location.origin}/j/${data.inviteCode}`
      const inviteQrSvg = renderQrSvg(inviteUrl, 176)
      const nextWorld = fromWorldSnapshot(data.snapshot)
      await saveWorldLocal(data.snapshot)
      this.patch({
        world: nextWorld,
        inviteUrl,
        inviteQrSvg,
        openPanel: "share"
      })
      await this.connectCloudWorld(data.worldId)
      this.notify(`World live on Cloud Run! Share /j/${data.inviteCode}`)
    } catch {
      this.patch({ mode: "outage_offline" })
      this.notify("Cloud unreachable — playing local offline mirror cleanly!", "warn")
    }
  }

  async loadInviteCode(code: string): Promise<void> {
    try {
      const res = await fetch(`/api/invites/${encodeURIComponent(code)}`, {
        signal: AbortSignal.timeout(6000)
      })
      if (!res.ok) {
        this.notify(`Invite code "${code}" not found`, "error")
        return
      }
      const data = (await res.json()) as { world: PendingInviteInfo }
      this.patch({
        pendingInvite: { ...data.world, code },
        kickedReason: null
      })
    } catch {
      this.notify("Could not reach Cloud Run server — staying offline", "warn")
    }
  }

  async submitGuestJoin(displayName: string, childMode: boolean): Promise<void> {
    const invite = this.state.pendingInvite
    if (!invite) return
    const identity = await updateGuestDisplayName(displayName.trim() || "Guest")
    this.patch({ identity, childAccountMode: childMode })

    try {
      const res = await fetch(`/api/worlds/${encodeURIComponent(invite.worldId)}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          actorId: identity.actorId,
          displayName: identity.displayName,
          pubKey: identity.pubKey,
          childMode
        }),
        signal: AbortSignal.timeout(8000)
      })

      const body = (await res.json()) as {
        error?: string
        requiresParentApproval?: boolean
        request?: ParentApprovalRequest
        parentApprovalUrl?: string
      }

      if (res.status === 202 && body.requiresParentApproval && body.request && body.parentApprovalUrl) {
        this.patch({
          waitingParentRequest: {
            request: body.request,
            parentApprovalUrl: body.parentApprovalUrl
          }
        })
        this.listenForParentApproval(body.request)
        return
      }

      if (!res.ok) {
        this.notify(body.error ?? "Unable to join world", "error")
        return
      }

      this.patch({
        pendingInvite: null,
        waitingParentRequest: null,
        kickedReason: null
      })
      window.history.replaceState({}, "", "/")
      await this.connectCloudWorld(invite.worldId)
      const inviteUrl = `${window.location.origin}/j/${invite.code}`
      this.patch({ inviteUrl, inviteQrSvg: renderQrSvg(inviteUrl, 176) })
      this.playCue("unlock_chime")
      this.notify(`Joined "${invite.name}" as ${identity.displayName}!`)
    } catch {
      this.notify("Cloud unreachable — unable to join invite right now", "error")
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
          this.notify("Parent approved! Joining world now...")
          this.patch({ waitingParentRequest: null, pendingInvite: null })
          window.history.replaceState({}, "", "/")
          void this.connectCloudWorld(resolved.worldId)
        } else if (resolved.status === "denied") {
          sse.close()
          this.sse = null
          this.patch({ waitingParentRequest: null })
          this.notify("Parent declined this world request.", "error")
        }
      } catch {
        // ignore
      }
    })
  }

  async loadParentApprovalPage(requestId: string): Promise<void> {
    try {
      const res = await fetch(`/api/parent/requests/${encodeURIComponent(requestId)}`, {
        signal: AbortSignal.timeout(6000)
      })
      if (!res.ok) {
        this.notify("Approval link expired or not found", "error")
        return
      }
      const data = (await res.json()) as { request: ParentApprovalRequest }
      this.patch({ parentReviewRequest: data.request })
    } catch {
      this.notify("Unable to load parent approval request", "error")
    }
  }

  async submitParentDecision(decision: "approved" | "denied"): Promise<void> {
    const req = this.state.parentReviewRequest
    if (!req) return
    const res = await fetch("/api/parent/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: req.requestId, decision })
    })
    if (res.ok) {
      const data = (await res.json()) as { request: ParentApprovalRequest }
      this.patch({
        parentReviewRequest: data.request,
        parentReviewDone:
          decision === "approved"
            ? `Approved! ${req.childName}'s screen unlocked immediately.`
            : `Denied request for ${req.childName}.`
      })
    }
  }

  async connectCloudWorld(worldId: string): Promise<void> {
    this.disconnectCloud()
    this.manualDisconnect = false
    this.patch({ mode: "connecting", kickedReason: null })

    const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:"
    const wsUrl = `${wsProto}//${window.location.host}/ws/${encodeURIComponent(worldId)}`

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
              sessionGen: this.sessionGen
            })
          )
        } else {
          ws.send(
            JSON.stringify({
              type: "Hello",
              worldId,
              actorId: this.state.identity.actorId,
              displayName: this.state.identity.displayName,
              pubKey: this.state.identity.pubKey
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
    this.notify("Simulating network drop — auto-rejoining with ResumeToken...", "warn")
    this.ws.close(4000, "simulated drop")
  }

  private handleServerMessage(msg: ServerWireMessage): void {
    switch (msg.type) {
      case "Welcome": {
        this.resumeToken = msg.resumeToken
        this.sessionGen = msg.sessionGen
        const nextWorld = fromWorldSnapshot(msg.snapshot)
        const inviteUrl = `${window.location.origin}/j/${nextWorld.manifest.inviteCode}`
        void saveWorldLocal(msg.snapshot)
        this.patch({
          mode: "online",
          world: nextWorld,
          terrainDigest: computeTerrainDigest(nextWorld.manifest.seed, nextWorld.manifest.generatorVersion),
          inviteUrl,
          inviteQrSvg: renderQrSvg(inviteUrl, 176),
          lockBanner: null
        })
        if (msg.resumed) {
          this.notify("Rejoined seamlessly without host restart!", "info")
        }
        break
      }
      case "SnapshotSync": {
        const nextWorld = fromWorldSnapshot(msg.snapshot)
        void saveWorldLocal(msg.snapshot)
        this.patch({
          world: nextWorld,
          terrainDigest: computeTerrainDigest(nextWorld.manifest.seed, nextWorld.manifest.generatorVersion)
        })
        if (msg.audioCue) this.playCue(msg.audioCue)
        if (msg.notice) this.notify(msg.notice)
        break
      }
      case "PlayerStates": {
        const players = { ...this.state.world.players }
        for (const p of msg.players) {
          players[p.actorId] = p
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
        if (!msg.ok && msg.reason) {
          this.playCue(msg.audioCue ?? "protected_buzz")
          this.notify(msg.reason, "error")
        } else if (msg.undoCount && msg.undoCount > 0) {
          this.notify(`Rolled back ${msg.undoCount} actions cleanly!`)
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
    const steps = this.clock.advance(dtSec, (tick, fixedDt) => {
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
      if (
        this.ws &&
        this.ws.readyState === WebSocket.OPEN &&
        (moveX !== 0 || moveZ !== 0 || jump || tick % 4 === 0)
      ) {
        this.ws.send(JSON.stringify({ type: "Input", frame }))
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
      this.ws.send(JSON.stringify({ type: "Command", command: cmd }))
      return
    }
    const outcome = applyWorldCommand(this.state.world, cmd, this.state.contentPack)
    if (!outcome.ok) {
      this.playCue(outcome.audioCue ?? "protected_buzz")
      this.notify(outcome.reason ?? "Action blocked", "error")
      return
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
    this.notify("No chest in this world yet — press 3 + Place to build one!", "warn")
  }

  async inspectTarget(targetId?: string | null): Promise<void> {
    const id = targetId ?? this.state.targetedPieceId ?? undefined
    this.patch({ openPanel: "inspect", inspectedTargetId: id ?? null })

    if (this.state.mode === "online") {
      try {
        const qs = id ? `?targetId=${encodeURIComponent(id)}` : ""
        const res = await fetch(
          `/api/worlds/${encodeURIComponent(this.state.world.manifest.worldId)}/audit${qs}`,
          { signal: AbortSignal.timeout(4000) }
        )
        if (res.ok) {
          const data = (await res.json()) as { entries: ReadonlyArray<AuditEntry> }
          this.patch({ inspectEntries: data.entries })
          return
        }
      } catch {
        // fallback to local snapshot log
      }
    }
    const localEntries = queryAuditLog(this.state.world, { targetId: id, limit: 50 })
    this.patch({ inspectEntries: localEntries })
  }

  chestPut(pieceId: string, itemId: string, itemName: string, qty = 1): void {
    this.dispatchCommand({
      kind: "ChestPut",
      commandId: randomId("cmd"),
      actorId: this.state.identity.actorId,
      actorName: this.state.identity.displayName,
      wallTimeMs: Date.now(),
      pieceId,
      itemId,
      itemName,
      qty
    })
  }

  chestTake(pieceId: string, itemId: string, qty = 1): void {
    this.dispatchCommand({
      kind: "ChestTake",
      commandId: randomId("cmd"),
      actorId: this.state.identity.actorId,
      actorName: this.state.identity.displayName,
      wallTimeMs: Date.now(),
      pieceId,
      itemId,
      qty
    })
  }

  chestToggleLock(pieceId: string, locked: boolean): void {
    this.dispatchCommand({
      kind: "ChestToggleLock",
      commandId: randomId("cmd"),
      actorId: this.state.identity.actorId,
      actorName: this.state.identity.displayName,
      wallTimeMs: Date.now(),
      pieceId,
      locked
    })
  }

  setMemberRole(targetActorId: string, role: Role): void {
    this.dispatchCommand({
      kind: "SetRole",
      commandId: randomId("cmd"),
      actorId: this.state.identity.actorId,
      actorName: this.state.identity.displayName,
      wallTimeMs: Date.now(),
      targetActorId,
      role
    })
  }

  banAndUndoActor(targetActorId: string, windowMinutes = 10): void {
    this.dispatchCommand({
      kind: "BanActor",
      commandId: randomId("cmd"),
      actorId: this.state.identity.actorId,
      actorName: this.state.identity.displayName,
      wallTimeMs: Date.now(),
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
      commandId: randomId("cmd"),
      actorId: this.state.identity.actorId,
      actorName: this.state.identity.displayName,
      wallTimeMs: Date.now(),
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
    const next = this.state.world.manifest.accessState === "locked" ? "open" : "locked"
    this.dispatchCommand({
      kind: "SetAccessState",
      commandId: randomId("cmd"),
      actorId: this.state.identity.actorId,
      actorName: this.state.identity.displayName,
      wallTimeMs: Date.now(),
      accessState: next,
      kickNonOwners: next === "locked"
    })
  }

  toggleModPack(): void {
    const pack = this.state.contentPack
    const nextId =
      this.state.world.manifest.modPackId === pack.alternateModPackId
        ? pack.defaultModPackId
        : pack.alternateModPackId
    this.dispatchCommand({
      kind: "SetModPack",
      commandId: randomId("cmd"),
      actorId: this.state.identity.actorId,
      actorName: this.state.identity.displayName,
      wallTimeMs: Date.now(),
      modPackId: nextId
    })
  }

  toggleTriggersPaused(): void {
    this.dispatchCommand({
      kind: "SetTriggersPaused",
      commandId: randomId("cmd"),
      actorId: this.state.identity.actorId,
      actorName: this.state.identity.displayName,
      wallTimeMs: Date.now(),
      paused: !this.state.world.manifest.triggersPaused
    })
  }

  async sendDemoStreamChat(sender: string, text: string): Promise<void> {
    const cleanText = text.trim()
    if (!cleanText) return
    if (this.state.mode === "online") {
      try {
        const res = await fetch(
          `/api/worlds/${encodeURIComponent(this.state.world.manifest.worldId)}/stream-chat`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              source: "demo",
              channel: this.state.twitchChannel ?? "gamebuilder_live",
              sender: sender.trim() || "MarsViewer",
              badge: "SUB",
              text: cleanText
            })
          }
        )
        const data = (await res.json()) as { ok?: boolean; reason?: string }
        if (!res.ok && data.reason) this.notify(data.reason, "warn")
        return
      } catch {
        // fallback offline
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
      this.notify("Share the world online first to connect live Twitch IRC!", "warn")
      return
    }
    const res = await fetch(
      `/api/worlds/${encodeURIComponent(this.state.world.manifest.worldId)}/twitch`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel })
      }
    )
    if (res.ok) {
      const data = (await res.json()) as { connected: boolean; channel: string | null }
      this.patch({ twitchChannel: data.channel })
      this.notify(
        data.connected
          ? `Connected to live Twitch chat #${data.channel}!`
          : "Disconnected Twitch IRC bridge"
      )
    }
  }

  setPanel(panel: HudPanelId): void {
    const next = this.state.openPanel === panel ? "none" : panel
    this.patch({ openPanel: next })
    if (next === "inspect") {
      void this.inspectTarget(this.state.targetedPieceId)
    }
  }

  dismissKicked(): void {
    this.patch({ kickedReason: null })
  }

  getActiveMod() {
    return getModPack(this.state.world.manifest.modPackId, this.state.contentPack)
  }
}
