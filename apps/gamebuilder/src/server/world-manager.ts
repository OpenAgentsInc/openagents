/**
 * Multi-world authoritative World Host Manager running 1 isolated Effect `Scope`
 * per active `worldId`, with 60s reconnect holds, 60s idle flush to GCS + Postgres,
 * live SSE notifications for 1-tap parental approval, and graceful `/drain`.
 */

import crypto from "node:crypto"
import { Duration, Effect, Exit, FiberMap, Layer, ManagedRuntime, PubSub, Schedule, Scope, Stream } from "effect"
import type WebSocket from "ws"
import type { InputFrame } from "@openagentsinc/effect-3d/sim"
import {
  DEFAULT_CONTENT_PACK,
  applyWorldCommand,
  createWorldState,
  enforceScheduledWorldClose,
  evaluateWorldSchedule,
  formatScheduleClosedReason,
  fromWorldSnapshot,
  getActorRole,
  isActorBanned,
  isAdminRole,
  isWorldOpenAt,
  joinOrResumePlayer,
  markPlayerConnectionState,
  migrateWorldSnapshot,
  negotiateProtocol,
  queryAuditLog,
  stepWorldTick,
  toWorldSnapshot,
  type ParentApprovalRequest,
  type ServerWireMessage,
  type StreamChatMessage,
  type WorldCommand,
  type WorldContentPack,
  type WorldSimState,
  type WorldSnapshot
} from "@openagentsinc/worlds"
import type { WorldsDb } from "./db.ts"
import type { WorldBlobStore } from "./gcs.ts"
import type { ActiveWorldSessionInfo, KickedChildWorldInfo } from "./parent-permissions.ts"
import { CommunityGateService } from "./community-gate.ts"
import {
  WorldBackupService,
  buildClonedWorldFromBackup,
  buildRestoredWorldState,
  toBackupSummary,
  type BackupReason,
  type BackupRetentionPolicy,
  type BackupSummary
} from "./backups.ts"
import { TwitchBridgeManager, detectStreamTrigger } from "./stream-bridge.ts"
import { runEnabledModHooksOnState } from "./custom-content.ts"

export interface WorldManagerOptions {
  readonly db: WorldsDb
  readonly blobs: WorldBlobStore
  readonly contentPack?: WorldContentPack | undefined
  readonly communityGate?: CommunityGateService | undefined
  readonly idleFlushMs?: number | undefined
  readonly reconnectHoldMs?: number | undefined
  readonly tickHz?: number | undefined
  readonly scheduleCheckIntervalMs?: number | undefined
  readonly backupPolicy?: Partial<BackupRetentionPolicy> | undefined
  readonly now?: (() => number) | undefined
}

interface PlayerSession {
  readonly actorId: string
  displayName: string
  pubKey: string
  resumeToken: string
  sessionGen: number
  protocolVersion: number
  capabilities: ReadonlyArray<string>
  ws: WebSocket | null
  disconnectedAtMs: number | null
}

interface ActiveWorldRuntime {
  readonly worldId: string
  state: WorldSimState
  dirty: boolean
  lastActivityMs: number
  lastFlushMs: number
  scheduleWarningSent: boolean
  readonly sessions: Map<string, PlayerSession>
  readonly pendingInputs: Map<string, Array<InputFrame>>
  readonly lastProcessedSeqByActor: Map<string, number>
}

export type SseEventListener = (eventName: string, data: unknown) => void

export interface WorldSseEvent {
  readonly channelKey: string
  readonly eventName: string
  readonly payload: unknown
}

const logWorldDebug = (op: string, err: unknown): void => {
  Effect.runFork(Effect.logDebug(`[gamebuilder] ${op}: ${err instanceof Error ? err.message : String(err)}`))
}

export class WorldManager {
  readonly db: WorldsDb
  readonly blobs: WorldBlobStore
  readonly backups: WorldBackupService
  readonly contentPack: WorldContentPack
  readonly communityGate: CommunityGateService
  readonly twitch = new TwitchBridgeManager()
  readonly idleFlushMs: number
  readonly reconnectHoldMs: number
  readonly tickHz: number
  readonly scheduleCheckIntervalMs: number
  readonly now: () => number

  private readonly effectRuntime = ManagedRuntime.make(Layer.empty)
  private runtimeDisposed = false
  private readonly activeWorlds = new Map<string, ActiveWorldRuntime>()
  private readonly sseListeners = new Map<string, Set<SseEventListener>>()
  private readonly ssePubSub: PubSub.PubSub<WorldSseEvent>
  private readonly managerScope: Scope.Closeable
  private readonly worldLoops: FiberMap.FiberMap<string, unknown, never>
  private parentAccessCheck:
    | ((input: {
        readonly worldId: string
        readonly worldName: string
        readonly hostActorId: string
        readonly hostName: string
        readonly actorId: string
        readonly displayName: string
        readonly isAdmin: boolean
      }) => Promise<{ readonly allowed: boolean; readonly reason?: string | undefined }>)
    | null = null
  private draining = false

  constructor(options: WorldManagerOptions) {
    this.db = options.db
    this.blobs = options.blobs
    this.contentPack = options.contentPack ?? DEFAULT_CONTENT_PACK
    this.communityGate =
      options.communityGate ?? new CommunityGateService({ ticketSecret: "gamebuilder-dev-secret" })
    this.idleFlushMs = options.idleFlushMs ?? 60_000
    this.reconnectHoldMs = options.reconnectHoldMs ?? 60_000
    this.tickHz = options.tickHz ?? 30
    this.scheduleCheckIntervalMs = options.scheduleCheckIntervalMs ?? 5_000
    this.now = options.now ?? (() => Date.now())
    this.backups = new WorldBackupService({
      db: this.db,
      blobs: this.blobs,
      policy: options.backupPolicy,
      now: this.now
    })
    this.ssePubSub = this.effectRuntime.runSync(PubSub.sliding<WorldSseEvent>(256))
    this.managerScope = this.effectRuntime.runSync(Scope.make())
    this.worldLoops = this.effectRuntime.runSync(
      FiberMap.make<string, unknown, never>().pipe(Scope.provide(this.managerScope))
    )
  }

  private runNonFatal<A>(op: string, task: () => Promise<A>, fallback: A): Promise<A> {
    const eff = Effect.tryPromise({
      try: task,
      catch: (err) => (err instanceof Error ? err.message : String(err))
    }).pipe(Effect.catch((msg) => Effect.logDebug(`[gamebuilder] ${op}: ${msg}`).pipe(Effect.as(fallback))))
    return this.runtimeDisposed ? Effect.runPromise(eff) : this.effectRuntime.runPromise(eff)
  }

  /** Reactive Effect `PubSub` stream of SSE events (optionally filtered by channelKey) (#14509). */
  sseStream(channelKey?: string): Stream.Stream<WorldSseEvent> {
    const base = Stream.fromPubSub(this.ssePubSub)
    return channelKey === undefined ? base : Stream.filter(base, (ev) => ev.channelKey === channelKey)
  }

  isDraining(): boolean {
    return this.draining
  }

  activeWorldCount(): number {
    return this.activeWorlds.size
  }

  setParentAccessCheck(
    check: (input: {
      readonly worldId: string
      readonly worldName: string
      readonly hostActorId: string
      readonly hostName: string
      readonly actorId: string
      readonly displayName: string
      readonly isAdmin: boolean
    }) => Promise<{ readonly allowed: boolean; readonly reason?: string | undefined }>
  ): void {
    this.parentAccessCheck = check
  }

  subscribeSse(channelKey: string, listener: SseEventListener): () => void {
    let set = this.sseListeners.get(channelKey)
    if (!set) {
      set = new Set()
      this.sseListeners.set(channelKey, set)
    }
    set.add(listener)
    return () => {
      set?.delete(listener)
      if (set && set.size === 0) this.sseListeners.delete(channelKey)
    }
  }

  emitSse(channelKey: string, eventName: string, payload: unknown): void {
    PubSub.publishUnsafe(this.ssePubSub, { channelKey, eventName, payload })
    const set = this.sseListeners.get(channelKey)
    if (!set) return
    for (const listener of set) {
      try {
        listener(eventName, payload)
      } catch (err) {
        logWorldDebug(`emitSse:${channelKey}`, err)
      }
    }
  }

  async publishOrCreateWorld(input: {
    readonly snapshot?: WorldSnapshot | Record<string, unknown> | undefined
    readonly name?: string | undefined
    readonly seed?: string | undefined
    readonly ownerActorId: string
    readonly ownerName: string
    readonly ownerPubKey?: string | undefined
    readonly starterTemplateId?: string | undefined
  }): Promise<WorldSnapshot> {
    let state: WorldSimState
    let preMigrationBackup: { readonly migrated: WorldSnapshot; readonly raw: unknown } | null = null
    if (input.snapshot) {
      const migrated = migrateWorldSnapshot(input.snapshot)
      if (migrated.report.migrated) {
        preMigrationBackup = { migrated: migrated.snapshot, raw: input.snapshot }
      }
      state = fromWorldSnapshot(migrated.snapshot)
      const existingCodeOwner = state.manifest.inviteCode
        ? await this.db.getWorldByInviteCode(state.manifest.inviteCode)
        : null
      const needsFreshCode =
        !state.manifest.inviteCode ||
        state.manifest.inviteCode === "LOCAL42" ||
        (existingCodeOwner !== null && existingCodeOwner.worldId !== state.manifest.worldId)
      if (needsFreshCode) {
        state = {
          ...state,
          manifest: {
            ...state.manifest,
            inviteCode: this.generateInviteCode(),
            updatedAtMs: Date.now()
          }
        }
      }
    } else {
      const worldId = `w_${crypto.randomBytes(6).toString("hex")}`
      const inviteCode = this.generateInviteCode()
      state = createWorldState({
        worldId,
        name: input.name ?? this.contentPack.defaultWorldName,
        seed: input.seed ?? this.contentPack.defaultSeed,
        ownerActorId: input.ownerActorId,
        ownerName: input.ownerName,
        ownerPubKey: input.ownerPubKey,
        inviteCode,
        starterTemplateId: input.starterTemplateId,
        contentPack: this.contentPack,
        nowMs: Date.now()
      })
    }

    const snap = toWorldSnapshot(state)
    const saved = await this.blobs.saveSnapshot(snap)
    await this.db.upsertWorld(snap, saved.snapshotKey)
    if (preMigrationBackup) {
      await this.runNonFatal("publish.preMigrationBackup", () => this.backups.createBackup(preMigrationBackup.migrated, "pre_migration", this.now(), preMigrationBackup.raw), undefined)
    }
    await this.runNonFatal("publish.rollingBackups", () => this.backups.maybeCreateRollingBackups(snap, this.now()), undefined)

    const existing = this.activeWorlds.get(snap.manifest.worldId)
    if (existing) {
      existing.state = state
      existing.dirty = false
      this.broadcast(existing, { type: "SnapshotSync", snapshot: snap, notice: "World updated" })
    }
    return snap
  }

  private async loadRawWorldSnapshot(worldId: string): Promise<unknown | null> {
    const rec = await this.db.getWorldById(worldId)
    if (!rec) return null
    try {
      const fromGcs = await this.blobs.loadLatestSnapshot(worldId)
      if (fromGcs) return fromGcs
    } catch (err) {
      logWorldDebug(`loadLatestSnapshot:${worldId}`, err)
    }
    return rec.fallbackSnapshot
  }

  async getWorldState(worldId: string): Promise<WorldSimState | null> {
    const runtime = await this.ensureWorldLoaded(worldId)
    return runtime ? runtime.state : null
  }

  async commitWorldState(
    worldId: string,
    nextState: WorldSimState,
    opts?: { readonly notice?: string | undefined; readonly audioCue?: string | undefined }
  ): Promise<WorldSnapshot> {
    const runtime = await this.ensureWorldLoaded(worldId)
    if (!runtime) {
      throw new Error(`World ${worldId} not found`)
    }
    runtime.state = nextState
    runtime.dirty = true
    runtime.lastActivityMs = Date.now()
    const snap = toWorldSnapshot(runtime.state)
    this.broadcast(runtime, {
      type: "SnapshotSync",
      snapshot: snap,
      ...(opts?.audioCue !== undefined ? { audioCue: opts.audioCue } : {}),
      ...(opts?.notice !== undefined ? { notice: opts.notice } : {})
    })
    await this.flushWorld(runtime)
    return snap
  }

  async getWorldSnapshot(worldId: string): Promise<WorldSnapshot | null> {
    const active = this.activeWorlds.get(worldId)
    if (active) return toWorldSnapshot(active.state)

    const raw = await this.loadRawWorldSnapshot(worldId)
    if (!raw) return null
    return migrateWorldSnapshot(raw).snapshot
  }

  async loadOrCreateWorld(input: {
    readonly worldId?: string | undefined
    readonly snapshot?: WorldSnapshot | Record<string, unknown> | undefined
    readonly name?: string | undefined
    readonly seed?: string | undefined
    readonly ownerActorId: string
    readonly ownerName: string
    readonly ownerPubKey?: string | undefined
    readonly starterTemplateId?: string | undefined
  }): Promise<WorldSnapshot> {
    if (input.worldId) {
      const existing = await this.ensureWorldLoaded(input.worldId)
      if (existing) {
        if (existing.dirty) {
          await this.flushWorld(existing)
        }
        return toWorldSnapshot(existing.state)
      }
    }
    return this.publishOrCreateWorld(input)
  }

  async ensureWorldLoaded(worldId: string): Promise<ActiveWorldRuntime | null> {
    const existing = this.activeWorlds.get(worldId)
    if (existing) {
      existing.lastActivityMs = Date.now()
      return existing
    }

    const raw = await this.loadRawWorldSnapshot(worldId)
    if (!raw) return null

    const migrated = migrateWorldSnapshot(raw)
    if (migrated.report.migrated) {
      await this.runNonFatal("load.preMigrationBackup", () => this.backups.createBackup(migrated.snapshot, "pre_migration", this.now(), raw), undefined)
    }
    const state = fromWorldSnapshot(migrated.snapshot)

    const runtime: ActiveWorldRuntime = {
      worldId,
      state,
      dirty: migrated.report.migrated,
      lastActivityMs: Date.now(),
      lastFlushMs: Date.now(),
      scheduleWarningSent: false,
      sessions: new Map(),
      pendingInputs: new Map(),
      lastProcessedSeqByActor: new Map()
    }

    this.activeWorlds.set(worldId, runtime)

    const tickIntervalMs = Math.max(10, Math.round(1000 / this.tickHz))
    const tickLoop = Effect.sync(() => this.stepActiveWorld(worldId)).pipe(
      Effect.repeat(Schedule.fixed(Duration.millis(tickIntervalMs)))
    )
    const idleLoop = Effect.tryPromise({
      try: () => this.checkIdleAndHolds(worldId),
      catch: (err) => (err instanceof Error ? err.message : String(err))
    }).pipe(
      Effect.catch((reason) => {
        logWorldDebug(`idleLoop:${worldId}`, reason)
        return Effect.void
      }),
      Effect.repeat(Schedule.fixed(Duration.millis(5000)))
    )
    const scheduleLoop = Effect.tryPromise({
      try: () => this.checkWorldSchedule(worldId),
      catch: (err) => (err instanceof Error ? err.message : String(err))
    }).pipe(
      Effect.catch((reason) => {
        logWorldDebug(`scheduleLoop:${worldId}`, reason)
        return Effect.void
      }),
      Effect.repeat(Schedule.fixed(Duration.millis(Math.max(50, this.scheduleCheckIntervalMs))))
    )

    const combinedWorldLoops = Effect.all([tickLoop, idleLoop, scheduleLoop], {
      concurrency: "unbounded"
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          this.twitch.disconnect(worldId)
        })
      ),
      Effect.asVoid
    )

    this.effectRuntime.runSync(FiberMap.run(this.worldLoops, worldId, combinedWorldLoops))
    return runtime
  }

  async handleClientConnect(
    worldId: string,
    ws: WebSocket,
    msg: {
      readonly type: "Hello" | "Resume"
      readonly actorId: string
      readonly displayName?: string | undefined
      readonly pubKey?: string | undefined
      readonly seatTicket?: string | undefined
      readonly resumeToken?: string | undefined
      readonly sessionGen?: number | undefined
      readonly protocolVersion?: number | undefined
      readonly capabilities?: ReadonlyArray<string> | undefined
    }
  ): Promise<void> {
    if (this.draining) {
      this.sendWs(ws, { type: "Kicked", reason: "Server is restarting for deploy; please reconnect." })
      ws.close(1012, "draining")
      return
    }

    const runtime = await this.ensureWorldLoaded(worldId)
    if (!runtime) {
      this.sendWs(ws, { type: "Kicked", reason: "World not found." })
      ws.close(4004, "not found")
      return
    }

    runtime.lastActivityMs = Date.now()

    if (this.parentAccessCheck) {
      const role = getActorRole(runtime.state, msg.actorId)
      const access = await this.parentAccessCheck({
        worldId,
        worldName: runtime.state.manifest.name,
        hostActorId: runtime.state.manifest.ownerActorId,
        hostName: runtime.state.manifest.ownerName,
        actorId: msg.actorId,
        displayName:
          (msg.displayName ?? runtime.sessions.get(msg.actorId)?.displayName ?? "Explorer")
            .trim()
            .slice(0, 28) || "Explorer",
        isAdmin: isAdminRole(role)
      })
      if (!access.allowed) {
        this.sendWs(ws, {
          type: "Kicked",
          reason: access.reason ?? "Parent permission required."
        })
        ws.close(4003, "parent permission required")
        return
      }
    }

    if (msg.type === "Resume") {
      const existing = runtime.sessions.get(msg.actorId)
      if (existing && msg.resumeToken && existing.resumeToken === msg.resumeToken) {
        const negotiation = negotiateProtocol({
          protocolVersion: msg.protocolVersion ?? existing.protocolVersion,
          capabilities: msg.capabilities ?? existing.capabilities
        })
        if (!negotiation.ok) {
          this.sendWs(ws, {
            type: "Kicked",
            reason: negotiation.rejectReason ?? "Unsupported protocol version."
          })
          ws.close(4002, "unsupported protocol")
          return
        }
        const nowMs = this.now()
        const role = getActorRole(runtime.state, msg.actorId)
        if (isActorBanned(runtime.state, msg.actorId, existing.pubKey)) {
          this.sendWs(ws, { type: "Kicked", reason: "You are banned from this world." })
          ws.close(4003, "banned")
          runtime.sessions.delete(msg.actorId)
          return
        }
        if (runtime.state.manifest.accessState === "locked" && !isAdminRole(role)) {
          this.sendWs(ws, { type: "Kicked", reason: "World is currently locked by the owner." })
          ws.close(4003, "locked")
          runtime.sessions.delete(msg.actorId)
          return
        }
        if (
          runtime.state.manifest.accessState === "scheduled" &&
          !isAdminRole(role) &&
          !isWorldOpenAt(runtime.state.manifest, nowMs)
        ) {
          this.sendWs(ws, {
            type: "Kicked",
            reason: formatScheduleClosedReason(runtime.state.manifest, nowMs)
          })
          ws.close(4003, "scheduled close")
          runtime.sessions.delete(msg.actorId)
          return
        }
        const gateCheck = this.communityGate.validateWsSeat(runtime.state, msg.actorId, msg.seatTicket, true)
        if (!gateCheck.allowed) {
          runtime.sessions.delete(msg.actorId)
          this.sendWs(ws, { type: "Kicked", reason: gateCheck.reason ?? "Access denied" })
          ws.close(4003, "gate denied")
          return
        }
        if (existing.ws && existing.ws !== ws) {
          try {
            existing.ws.close(4001, "superseded")
          } catch (err) {
            logWorldDebug("closeWs:superseded", err)
          }
        }
        existing.ws = ws
        existing.disconnectedAtMs = null
        existing.sessionGen += 1
        existing.protocolVersion = negotiation.negotiatedProtocolVersion
        existing.capabilities = negotiation.capabilities
        runtime.state = markPlayerConnectionState(runtime.state, msg.actorId, true, false)

        const snap = toWorldSnapshot(runtime.state)
        this.sendWs(ws, {
          type: "Welcome",
          actorId: msg.actorId,
          role: runtime.state.players[msg.actorId]?.role ?? "builder",
          resumeToken: existing.resumeToken,
          sessionGen: existing.sessionGen,
          resumed: true,
          snapshot: snap,
          protocolVersion: negotiation.negotiatedProtocolVersion,
          serverProtocolVersion: negotiation.serverProtocolVersion,
          capabilities: negotiation.capabilities,
          ...(negotiation.compatNotice !== undefined ? { compatNotice: negotiation.compatNotice } : {})
        })
        this.broadcast(runtime, {
          type: "SnapshotSync",
          snapshot: snap,
          notice: `${existing.displayName} rejoined seamlessly`
        })
        return
      }
    }

    const negotiation = negotiateProtocol({
      protocolVersion: msg.protocolVersion,
      capabilities: msg.capabilities
    })
    if (!negotiation.ok) {
      this.sendWs(ws, {
        type: "Kicked",
        reason: negotiation.rejectReason ?? "Unsupported protocol version."
      })
      ws.close(4002, "unsupported protocol")
      return
    }
    const gateCheck = this.communityGate.validateWsSeat(runtime.state, msg.actorId, msg.seatTicket, false)
    if (!gateCheck.allowed) {
      this.sendWs(ws, { type: "Kicked", reason: gateCheck.reason ?? "Access denied" })
      ws.close(4003, "gate denied")
      return
    }

    const displayName = (msg.displayName ?? "Explorer").trim().slice(0, 28) || "Explorer"
    const pubKey = msg.pubKey ?? `ed25519:${msg.actorId}`
    const joined = joinOrResumePlayer(runtime.state, msg.actorId, displayName, pubKey, this.now())
    if (!joined.ok) {
      this.sendWs(ws, { type: "Kicked", reason: joined.reason ?? "Access denied" })
      ws.close(4003, "denied")
      return
    }

    runtime.state = joined.state
    const joinedPlayer = runtime.state.players[msg.actorId]
    if (joinedPlayer && joinedPlayer.lastProcessedSeq !== undefined) {
      runtime.state = {
        ...runtime.state,
        players: {
          ...runtime.state.players,
          [msg.actorId]: {
            ...joinedPlayer,
            lastProcessedSeq: 0
          }
        }
      }
    }
    runtime.pendingInputs.delete(msg.actorId)
    runtime.lastProcessedSeqByActor.delete(msg.actorId)
    runtime.dirty = true

    const prevSess = runtime.sessions.get(msg.actorId)
    if (prevSess?.ws && prevSess.ws !== ws) {
      try {
        prevSess.ws.close(4001, "reconnected")
      } catch (err) {
        logWorldDebug("closeWs:reconnected", err)
      }
    }

    const resumeToken = prevSess?.resumeToken ?? crypto.randomBytes(16).toString("hex")
    const sessionGen = (prevSess?.sessionGen ?? 0) + 1
    runtime.sessions.set(msg.actorId, {
      actorId: msg.actorId,
      displayName,
      pubKey,
      resumeToken,
      sessionGen,
      protocolVersion: negotiation.negotiatedProtocolVersion,
      capabilities: negotiation.capabilities,
      ws,
      disconnectedAtMs: null
    })

    const snap = toWorldSnapshot(runtime.state)
    this.sendWs(ws, {
      type: "Welcome",
      actorId: msg.actorId,
      role: runtime.state.players[msg.actorId]?.role ?? "builder",
      resumeToken,
      sessionGen,
      resumed: false,
      snapshot: snap,
      protocolVersion: negotiation.negotiatedProtocolVersion,
      serverProtocolVersion: negotiation.serverProtocolVersion,
      capabilities: negotiation.capabilities,
      ...(negotiation.compatNotice !== undefined ? { compatNotice: negotiation.compatNotice } : {})
    })
    this.broadcast(runtime, {
      type: "SnapshotSync",
      snapshot: snap,
      notice: `${displayName} joined`
    })
    void this.flushWorld(runtime)
  }

  handleClientDisconnect(worldId: string, actorId: string, ws: WebSocket): void {
    const runtime = this.activeWorlds.get(worldId)
    if (!runtime) return
    const sess = runtime.sessions.get(actorId)
    if (!sess || sess.ws !== ws) return

    sess.ws = null
    sess.disconnectedAtMs = Date.now()
    runtime.state = markPlayerConnectionState(runtime.state, actorId, false, true)
    const ackedSeqByActor: Record<string, number> = {}
    for (const [id, seq] of runtime.lastProcessedSeqByActor.entries()) {
      ackedSeqByActor[id] = seq
    }
    this.broadcast(runtime, {
      type: "PlayerStates",
      tick: runtime.state.tick,
      players: Object.values(runtime.state.players),
      ackedSeqByActor
    })
  }

  handleClientInput(worldId: string, frame: InputFrame): void {
    const runtime = this.activeWorlds.get(worldId)
    if (!runtime) return
    runtime.lastActivityMs = Date.now()
    const lastAck = runtime.lastProcessedSeqByActor.get(frame.actorId) ?? 0
    if (frame.seq <= lastAck) return
    let queue = runtime.pendingInputs.get(frame.actorId)
    if (!queue) {
      queue = []
      runtime.pendingInputs.set(frame.actorId, queue)
    }
    if (queue.some((queued) => queued.seq === frame.seq)) return
    queue.push(frame)
    if (queue.length > 16) {
      queue.sort((a, b) => a.seq - b.seq)
      queue.splice(0, queue.length - 16)
    }
  }

  async handleClientCommand(
    worldId: string,
    ws: WebSocket | null,
    cmd: WorldCommand
  ): Promise<{ readonly ok: boolean; readonly reason?: string | undefined; readonly kickedActors?: ReadonlyArray<string> | undefined }> {
    const runtime = await this.ensureWorldLoaded(worldId)
    if (!runtime) return { ok: false, reason: "World not found" }

    runtime.lastActivityMs = Date.now()
    const serverNowMs = this.now()
    if (
      runtime.state.manifest.accessState === "scheduled" &&
      cmd.kind !== "TriggerStreamEvent" &&
      !isAdminRole(getActorRole(runtime.state, cmd.actorId)) &&
      !isWorldOpenAt(runtime.state.manifest, serverNowMs)
    ) {
      const reason = formatScheduleClosedReason(runtime.state.manifest, serverNowMs)
      if (ws) {
        this.sendWs(ws, {
          type: "CommandResult",
          commandId: cmd.commandId,
          ok: false,
          reason,
          audioCue: "protected_buzz"
        })
      }
      return { ok: false, reason }
    }
    const outcome = applyWorldCommand(runtime.state, cmd, this.contentPack)
    runtime.state = outcome.state

    if (ws) {
      this.sendWs(ws, {
        type: "CommandResult",
        commandId: cmd.commandId,
        ok: outcome.ok,
        ...(outcome.reason !== undefined ? { reason: outcome.reason } : {}),
        ...(outcome.audioCue !== undefined ? { audioCue: outcome.audioCue } : {}),
        ...(outcome.undoCount !== undefined ? { undoCount: outcome.undoCount } : {})
      })
    }

    if (outcome.ok) {
      runtime.dirty = true
      if (outcome.auditEntry) {
        const entry = outcome.auditEntry
        await this.runNonFatal("command.appendAudit", () => this.db.appendAuditEntry(worldId, entry), undefined)
      }
      if (cmd.kind === "BanActor" || cmd.kind === "UndoActorActions") {
        await this.runNonFatal("command.syncAuditUndone", () => this.db.syncAuditUndoneFlags(worldId, runtime.state.auditLog), undefined)
      }

      let kickedList = Array.from(outcome.kickedActors ?? [])
      if (cmd.kind === "SetAccessGate") {
        const extraKicks = this.communityGate.findIneligibleActiveSeats(
          worldId,
          runtime.state,
          runtime.sessions.keys()
        )
        kickedList = Array.from(new Set([...kickedList, ...extraKicks]))
        for (const pid of extraKicks) {
          runtime.state = markPlayerConnectionState(runtime.state, pid, false, false)
        }
        this.communityGate.revokeTrackedSeats(worldId, kickedList)
      }

      if (cmd.kind === "SetAccessState" && cmd.accessState === "locked" && kickedList.length) {
        for (const targetId of kickedList) {
          const sess = runtime.sessions.get(targetId)
          if (sess?.ws) {
            this.sendWs(sess.ws, {
              type: "LockCountdown",
              secondsRemaining: 3,
              message: `${cmd.actorName} locked the world.`
            })
            this.sendWs(sess.ws, {
              type: "Kicked",
              reason: `World locked by ${cmd.actorName}`
            })
            try {
              sess.ws.close(4003, "world locked")
            } catch (err) {
              logWorldDebug("closeWs:worldLocked", err)
            }
            sess.ws = null
          }
          runtime.sessions.delete(targetId)
        }
      } else if (kickedList.length) {
        const kickReason =
          cmd.kind === "SetAccessGate"
            ? `Access revoked or class ended by ${cmd.actorName}`
            : `Banned by ${cmd.actorName}`
        for (const targetId of kickedList) {
          const sess = runtime.sessions.get(targetId)
          if (sess?.ws) {
            this.sendWs(sess.ws, {
              type: "Kicked",
              reason: kickReason
            })
            try {
              sess.ws.close(4003, cmd.kind === "SetAccessGate" ? "access revoked" : "banned")
            } catch (err) {
              logWorldDebug("closeWs:accessRevoked", err)
            }
            sess.ws = null
          }
          runtime.sessions.delete(targetId)
        }
      }

      if (cmd.kind === "SetWorldSchedule" || cmd.kind === "SetAccessState") {
        runtime.scheduleWarningSent = false
      }

      let syncNotice = outcome.auditEntry?.summary
      let syncAudioCue = outcome.audioCue
      if (cmd.kind === "PlacePiece") {
        const modHook = runEnabledModHooksOnState(
          runtime.state,
          "onPiecePlaced",
          {
            actorId: cmd.actorId,
            actorName: cmd.actorName,
            pieceId: outcome.auditEntry?.targetId,
            pieceKind: cmd.pieceKind,
            x: cmd.x,
            y: cmd.y,
            z: cmd.z
          },
          { nowMs: this.now() }
        )
        runtime.state = modHook.state
        if (modHook.notices[0]) syncNotice = modHook.notices[0]
        if (modHook.audioCues[0]) syncAudioCue = modHook.audioCues[0].cue
      }

      const snap = toWorldSnapshot(runtime.state)
      this.broadcast(runtime, {
        type: "SnapshotSync",
        snapshot: snap,
        ...(syncAudioCue !== undefined ? { audioCue: syncAudioCue } : {}),
        ...(syncNotice !== undefined ? { notice: syncNotice } : {})
      })
      void this.flushWorld(runtime)
      return { ok: outcome.ok, reason: outcome.reason, kickedActors: kickedList }
    }

    return { ok: outcome.ok, reason: outcome.reason }
  }

  async applyReconciledState(
    worldId: string,
    nextState: WorldSimState,
    notice: string
  ): Promise<WorldSnapshot | null> {
    const runtime = await this.ensureWorldLoaded(worldId)
    if (!runtime) return null
    const prevNextSeq = runtime.state.nextAuditSeq
    runtime.state = nextState
    runtime.dirty = true
    runtime.lastActivityMs = Date.now()
    for (const entry of nextState.auditLog) {
      if (entry.seq >= prevNextSeq) {
        await this.runNonFatal("moderation.appendAudit", () => this.db.appendAuditEntry(worldId, entry), undefined)
      }
    }
    const snap = toWorldSnapshot(runtime.state)
    this.broadcast(runtime, { type: "SnapshotSync", snapshot: snap, notice })
    await this.flushWorld(runtime)
    return snap
  }

  async handleAuditQuery(
    worldId: string,
    ws: WebSocket,
    requestId: string,
    filter: { readonly targetId?: string | undefined; readonly actorId?: string | undefined }
  ): Promise<void> {
    const dbRows = await this.runNonFatal("auditQuery.db", () => this.db.queryAuditLog(worldId, { ...filter, limit: 50 }), [])
    if (dbRows.length > 0) {
      this.sendWs(ws, { type: "AuditResult", requestId, entries: dbRows })
      return
    }
    const runtime = this.activeWorlds.get(worldId)
    const entries = runtime ? queryAuditLog(runtime.state, filter) : []
    this.sendWs(ws, { type: "AuditResult", requestId, entries })
  }

  async injectStreamChat(
    worldId: string,
    msg: {
      readonly source: "twitch" | "demo" | "system"
      readonly channel: string
      readonly sender: string
      readonly badge?: string | undefined
      readonly text: string
    }
  ): Promise<{ readonly ok: boolean; readonly triggered?: string | undefined; readonly reason?: string | undefined }> {
    const runtime = await this.ensureWorldLoaded(worldId)
    if (!runtime) return { ok: false, reason: "World not found" }

    const trigger = detectStreamTrigger(msg.text)
    if (trigger) {
      const res = await this.handleClientCommand(worldId, null, {
        kind: "TriggerStreamEvent",
        commandId: `sc_${crypto.randomBytes(4).toString("hex")}`,
        actorId: `stream:${msg.sender}`,
        actorName: msg.sender,
        wallTimeMs: Date.now(),
        source: msg.source,
        channel: msg.channel,
        sender: msg.sender,
        ...(msg.badge !== undefined ? { badge: msg.badge } : {}),
        text: msg.text,
        trigger
      })
      if (res.ok && !runtime.state.manifest.triggersPaused) {
        this.applyChatModHooks(runtime, msg, trigger)
      }
      return { ok: res.ok, triggered: res.ok ? trigger : undefined, reason: res.reason }
    }

    const chatEntry: StreamChatMessage = {
      id: `chat_${crypto.randomBytes(4).toString("hex")}`,
      source: msg.source,
      channel: msg.channel,
      sender: msg.sender,
      ...(msg.badge !== undefined ? { badge: msg.badge } : {}),
      text: msg.text,
      wallTimeMs: Date.now()
    }
    runtime.state = {
      ...runtime.state,
      streamChat: [...runtime.state.streamChat.slice(-49), chatEntry]
    }
    this.broadcast(runtime, { type: "StreamChat", message: chatEntry })

    if (!runtime.state.manifest.triggersPaused) {
      this.applyChatModHooks(runtime, msg)
    }
    return { ok: true }
  }

  private applyChatModHooks(
    runtime: ActiveWorldRuntime,
    msg: { readonly sender: string; readonly text: string },
    trigger?: string
  ): void {
    const modHook = runEnabledModHooksOnState(
      runtime.state,
      "onChatTrigger",
      {
        actorId: `stream:${msg.sender}`,
        actorName: msg.sender,
        text: msg.text,
        ...(trigger !== undefined ? { trigger } : {})
      },
      { nowMs: this.now() }
    )
    if (
      modHook.spawnedPieces.length > 0 ||
      modHook.notices.length > 0 ||
      modHook.audioCues.length > 0
    ) {
      runtime.state = modHook.state
      runtime.dirty = true
      this.broadcast(runtime, {
        type: "SnapshotSync",
        snapshot: toWorldSnapshot(runtime.state),
        ...(modHook.audioCues[0] ? { audioCue: modHook.audioCues[0].cue } : {}),
        ...(modHook.notices[0] ? { notice: modHook.notices[0] } : {})
      })
      void this.flushWorld(runtime)
    }
  }

  connectTwitchChannel(worldId: string, channel: string): { readonly channel: string } {
    return this.twitch.connect(worldId, channel, (chat) => {
      void this.injectStreamChat(worldId, chat)
    })
  }

  async createParentRequest(input: {
    readonly worldId: string
    readonly worldName: string
    readonly inviteCode: string
    readonly childActorId: string
    readonly childName: string
  }): Promise<ParentApprovalRequest> {
    const req: ParentApprovalRequest = {
      requestId: `par_${crypto.randomBytes(6).toString("hex")}`,
      worldId: input.worldId,
      worldName: input.worldName,
      inviteCode: input.inviteCode,
      childActorId: input.childActorId,
      childName: input.childName,
      status: "pending",
      createdAtMs: Date.now()
    }
    await this.db.createParentApproval(req)
    return req
  }

  kickActorFromWorlds(
    actorId: string,
    shouldKick: (info: ActiveWorldSessionInfo) => boolean,
    reason: string
  ): ReadonlyArray<KickedChildWorldInfo> {
    const kicked: Array<KickedChildWorldInfo> = []
    for (const [worldId, runtime] of this.activeWorlds.entries()) {
      const sess = runtime.sessions.get(actorId)
      if (!sess) continue
      const info: ActiveWorldSessionInfo = {
        worldId,
        worldName: runtime.state.manifest.name,
        hostActorId: runtime.state.manifest.ownerActorId,
        hostName: runtime.state.manifest.ownerName
      }
      if (!shouldKick(info)) continue
      if (sess.ws) {
        this.sendWs(sess.ws, { type: "Kicked", reason })
        try {
          sess.ws.close(4003, "parent permission revoked")
        } catch (err) {
          logWorldDebug("closeWs:parentRevoked", err)
        }
        sess.ws = null
      }
      runtime.sessions.delete(actorId)
      runtime.state = markPlayerConnectionState(runtime.state, actorId, false, false)
      this.broadcast(runtime, {
        type: "PlayerStates",
        tick: runtime.state.tick,
        players: Object.values(runtime.state.players)
      })
      kicked.push({ ...info, displayName: sess.displayName })
    }
    return kicked
  }

  async resolveParentRequest(
    requestId: string,
    status: "approved" | "denied"
  ): Promise<ParentApprovalRequest | null> {
    const resolved = await this.db.resolveParentApproval(requestId, status, Date.now())
    if (!resolved) return null
    this.emitSse(`actor:${resolved.childActorId}`, "parent_approval", resolved)
    this.emitSse(`request:${resolved.requestId}`, "parent_approval", resolved)
    return resolved
  }

  private stepActiveWorld(worldId: string): void {
    const runtime = this.activeWorlds.get(worldId)
    if (!runtime) return
    if (runtime.pendingInputs.size === 0) return

    const inputs: Array<InputFrame> = []
    for (const [actorId, queue] of runtime.pendingInputs.entries()) {
      if (queue.length === 0) continue
      if (queue.length > 1) {
        queue.sort((a, b) => a.seq - b.seq)
      }
      const batch = queue.splice(0, 8)
      for (const frame of batch) {
        inputs.push(frame)
      }
      if (queue.length === 0) {
        runtime.pendingInputs.delete(actorId)
      }
    }
    if (inputs.length === 0) return

    const nextTick = runtime.state.tick + 1
    runtime.state = stepWorldTick(runtime.state, nextTick, 1 / this.tickHz, inputs, this.contentPack)

    for (const frame of inputs) {
      const prev = runtime.lastProcessedSeqByActor.get(frame.actorId) ?? 0
      if (frame.seq > prev) {
        runtime.lastProcessedSeqByActor.set(frame.actorId, frame.seq)
      }
    }

    const ackedSeqByActor: Record<string, number> = {}
    for (const [actorId, seq] of runtime.lastProcessedSeqByActor.entries()) {
      ackedSeqByActor[actorId] = seq
    }

    this.broadcast(runtime, {
      type: "PlayerStates",
      tick: nextTick,
      players: Object.values(runtime.state.players),
      ackedSeqByActor
    })
  }

  async checkWorldSchedule(worldId: string): Promise<void> {
    const runtime = this.activeWorlds.get(worldId)
    if (!runtime) return
    const manifest = runtime.state.manifest
    if (manifest.accessState !== "scheduled") {
      runtime.scheduleWarningSent = false
      return
    }

    const nowMs = this.now()
    const evaluation = manifest.schedule
      ? evaluateWorldSchedule(manifest.schedule, nowMs)
      : {
          isOpen: false,
          inClosingWarning: false,
          minutesUntilClose: null,
          nextOpenAtMs: null,
          summary: "Closed, no hours set"
        }

    if (evaluation.isOpen) {
      if (evaluation.inClosingWarning) {
        if (!runtime.scheduleWarningSent) {
          runtime.scheduleWarningSent = true
          const mins = evaluation.minutesUntilClose ?? 1
          const warningMessage = `World closes in ${mins} min (scheduled hours).`
          for (const sess of runtime.sessions.values()) {
            if (sess.ws) {
              this.sendWs(sess.ws, {
                type: "LockCountdown",
                secondsRemaining: mins * 60,
                message: warningMessage
              })
            }
          }
          this.broadcast(runtime, {
            type: "SnapshotSync",
            snapshot: toWorldSnapshot(runtime.state),
            audioCue: "lock_alarm",
            notice: warningMessage
          })
        }
      } else {
        runtime.scheduleWarningSent = false
      }
      return
    }

    runtime.scheduleWarningSent = false
    const reason = formatScheduleClosedReason(manifest, nowMs)
    const closed = enforceScheduledWorldClose(runtime.state, nowMs, reason)
    if (closed.kickedActors.length === 0) return

    runtime.state = closed.state
    runtime.dirty = true
    if (closed.auditEntry) {
      const entry = closed.auditEntry
      await this.runNonFatal("closeWindow.appendAudit", () => this.db.appendAuditEntry(worldId, entry), undefined)
    }

    for (const targetId of closed.kickedActors) {
      const sess = runtime.sessions.get(targetId)
      if (sess?.ws) {
        this.sendWs(sess.ws, { type: "Kicked", reason })
        try {
          sess.ws.close(4003, "scheduled close")
        } catch (err) {
          logWorldDebug("closeWs:scheduledClose", err)
        }
        sess.ws = null
      }
      runtime.sessions.delete(targetId)
    }

    this.broadcast(runtime, {
      type: "SnapshotSync",
      snapshot: toWorldSnapshot(runtime.state),
      audioCue: "lock_alarm",
      ...(closed.auditEntry ? { notice: closed.auditEntry.summary } : {})
    })
    void this.flushWorld(runtime)
  }

  private async checkIdleAndHolds(worldId: string): Promise<void> {
    const runtime = this.activeWorlds.get(worldId)
    if (!runtime) return
    const now = Date.now()

    let connectedCount = 0
    for (const [actorId, sess] of runtime.sessions.entries()) {
      if (sess.ws) {
        connectedCount += 1
      } else if (sess.disconnectedAtMs !== null && now - sess.disconnectedAtMs > this.reconnectHoldMs) {
        runtime.sessions.delete(actorId)
        runtime.state = markPlayerConnectionState(runtime.state, actorId, false, false)
      }
    }

    if (runtime.dirty && now - runtime.lastFlushMs > 15_000) {
      await this.flushWorld(runtime)
    }

    if (connectedCount === 0 && runtime.sessions.size === 0 && now - runtime.lastActivityMs >= this.idleFlushMs) {
      await this.hibernateWorld(worldId)
    }
  }

  async flushWorld(runtime: ActiveWorldRuntime): Promise<void> {
    try {
      const snap = toWorldSnapshot(runtime.state)
      const saved = await this.blobs.saveSnapshot(snap)
      await this.db.upsertWorld(snap, saved.snapshotKey)
      await this.backups.maybeCreateRollingBackups(snap, this.now())
      runtime.dirty = false
      runtime.lastFlushMs = Date.now()
    } catch (err) {
      const logEff = Effect.logError(`[gamebuilder] flush failed for ${runtime.worldId}: ${err instanceof Error ? err.message : String(err)}`)
      if (this.runtimeDisposed) Effect.runFork(logEff)
      else this.effectRuntime.runFork(logEff)
    }
  }

  async listWorldBackups(
    worldId: string,
    limit = 100
  ): Promise<ReadonlyArray<BackupSummary> | null> {
    const snap = await this.getWorldSnapshot(worldId)
    if (!snap) return null
    return this.backups.listBackups(worldId, limit)
  }

  async createWorldBackup(
    worldId: string,
    input: {
      readonly reason?: BackupReason | undefined
      readonly actorId?: string | undefined
      readonly actorName?: string | undefined
      readonly snapshot?: WorldSnapshot | Record<string, unknown> | undefined
    } = {}
  ): Promise<
    | { readonly ok: true; readonly status: 200; readonly backup: BackupSummary }
    | { readonly ok: false; readonly status: 403 | 404; readonly error: string }
  > {
    const reason: BackupReason = input.reason ?? "manual"
    let snap = await this.getWorldSnapshot(worldId)

    if (!snap) {
      if (reason === "offline_sync" && input.snapshot) {
        const migrated = migrateWorldSnapshot(input.snapshot).snapshot
        const syncedSnap: WorldSnapshot = {
          ...migrated,
          manifest: {
            ...migrated.manifest,
            worldId
          }
        }
        snap = await this.publishOrCreateWorld({
          snapshot: syncedSnap,
          ownerActorId: input.actorId || syncedSnap.manifest.ownerActorId,
          ownerName: input.actorName || syncedSnap.manifest.ownerName
        })
      } else {
        return { ok: false, status: 404, error: "World not found" }
      }
    } else if (input.actorId) {
      const role = getActorRole(fromWorldSnapshot(snap), input.actorId)
      if (!isAdminRole(role)) {
        return { ok: false, status: 403, error: "Only owners and co-owners can create backups." }
      }
    }

    if (reason === "offline_sync" && input.snapshot) {
      const migrated = migrateWorldSnapshot(input.snapshot).snapshot
      snap = {
        ...migrated,
        manifest: {
          ...migrated.manifest,
          worldId
        }
      }
    }

    const record = await this.backups.createBackup(snap, reason, this.now())
    return { ok: true, status: 200, backup: toBackupSummary(record) }
  }

  async restoreWorldBackup(
    worldId: string,
    input: {
      readonly backupId: string
      readonly actorId: string
      readonly actorName?: string | undefined
      readonly cloneAsNewWorld?: boolean | undefined
      readonly cloneName?: string | undefined
    }
  ): Promise<
    | {
        readonly ok: true
        readonly status: 200
        readonly cloned: boolean
        readonly worldId: string
        readonly inviteCode: string
        readonly safetyBackup: BackupSummary
        readonly restoredBackup: BackupSummary
        readonly snapshot: WorldSnapshot
      }
    | { readonly ok: false; readonly status: 400 | 403 | 404; readonly error: string }
  > {
    if (!input.backupId.trim()) {
      return { ok: false, status: 400, error: "backupId is required." }
    }
    const active = this.activeWorlds.get(worldId)
    const currentSnap = active ? toWorldSnapshot(active.state) : await this.getWorldSnapshot(worldId)
    if (!currentSnap) {
      return { ok: false, status: 404, error: "World not found" }
    }
    const currentState = active ? active.state : fromWorldSnapshot(currentSnap)
    const role = getActorRole(currentState, input.actorId)
    if (!input.actorId || !isAdminRole(role)) {
      return { ok: false, status: 403, error: "Only owners and co-owners can restore backups." }
    }

    const loaded = await this.backups.loadBackupSnapshot(worldId, input.backupId)
    if (!loaded) {
      return { ok: false, status: 404, error: "Backup not found" }
    }

    const nowMs = this.now()
    const actorName =
      input.actorName?.trim() ||
      currentState.members[input.actorId]?.displayName ||
      currentState.manifest.ownerName ||
      "Owner"
    const safetyRecord = await this.backups.createBackup(currentSnap, "pre_restore", nowMs)

    if (input.cloneAsNewWorld) {
      const newWorldId = `w_${crypto.randomBytes(6).toString("hex")}`
      const newInviteCode = this.generateInviteCode()
      const cloned = buildClonedWorldFromBackup({
        sourceState: currentState,
        targetSnapshot: loaded.snapshot,
        backupRecord: loaded.record,
        safetyBackupId: safetyRecord.backupId,
        actorId: input.actorId,
        actorName,
        newWorldId,
        newInviteCode,
        cloneName: input.cloneName,
        nowMs
      })
      const savedClone = await this.blobs.saveSnapshot(cloned.clonedSnapshot)
      await this.db.upsertWorld(cloned.clonedSnapshot, savedClone.snapshotKey)
      await this.runNonFatal("clone.appendCloneAudit", () => this.db.appendAuditEntry(newWorldId, cloned.cloneAuditEntry), undefined)
      await this.backups.createBackup(cloned.clonedSnapshot, "manual", nowMs)

      await this.runNonFatal("clone.appendSourceAudit", () => this.db.appendAuditEntry(worldId, cloned.sourceAuditEntry), undefined)
      const updatedSourceSnap = toWorldSnapshot(cloned.sourceStateUpdated)
      await this.db.upsertWorld(updatedSourceSnap)
      if (active) {
        active.state = cloned.sourceStateUpdated
        this.broadcast(active, {
          type: "SnapshotSync",
          snapshot: updatedSourceSnap,
          notice: cloned.sourceAuditEntry.summary
        })
      }

      return {
        ok: true,
        status: 200,
        cloned: true,
        worldId: newWorldId,
        inviteCode: newInviteCode,
        safetyBackup: toBackupSummary(safetyRecord),
        restoredBackup: toBackupSummary(loaded.record),
        snapshot: cloned.clonedSnapshot
      }
    }

    const activeActorIds = new Set<string>()
    if (active) {
      for (const [id, sess] of active.sessions.entries()) {
        if (sess.ws) activeActorIds.add(id)
      }
    }
    const restored = buildRestoredWorldState({
      currentState,
      targetSnapshot: loaded.snapshot,
      backupRecord: loaded.record,
      safetyBackupId: safetyRecord.backupId,
      actorId: input.actorId,
      actorName,
      nowMs,
      activeSessionActorIds: activeActorIds
    })

    const saved = await this.blobs.saveSnapshot(restored.snapshot)
    await this.db.upsertWorld(restored.snapshot, saved.snapshotKey)
    await this.runNonFatal("restore.appendAudit", () => this.db.appendAuditEntry(worldId, restored.auditEntry), undefined)

    if (active) {
      active.state = restored.state
      active.dirty = false
      active.lastFlushMs = nowMs
      this.broadcast(active, {
        type: "SnapshotSync",
        snapshot: restored.snapshot,
        notice: restored.auditEntry.summary
      })
    }

    return {
      ok: true,
      status: 200,
      cloned: false,
      worldId,
      inviteCode: restored.snapshot.manifest.inviteCode,
      safetyBackup: toBackupSummary(safetyRecord),
      restoredBackup: toBackupSummary(loaded.record),
      snapshot: restored.snapshot
    }
  }

  async hibernateWorld(worldId: string): Promise<void> {
    const runtime = this.activeWorlds.get(worldId)
    if (!runtime) return
    await this.flushWorld(runtime)
    this.activeWorlds.delete(worldId)
    await this.effectRuntime.runPromise(FiberMap.remove(this.worldLoops, worldId))
  }

  async drainAll(): Promise<{ readonly flushedWorlds: number }> {
    this.draining = true
    const ids = Array.from(this.activeWorlds.keys())
    for (const worldId of ids) {
      const runtime = this.activeWorlds.get(worldId)
      if (!runtime) continue
      for (const sess of runtime.sessions.values()) {
        if (sess.ws) {
          this.sendWs(sess.ws, {
            type: "LockCountdown",
            secondsRemaining: 2,
            message: "Migrating world host…"
          })
          try {
            sess.ws.close(1012, "draining")
          } catch (err) {
            logWorldDebug("closeWs:draining", err)
          }
        }
      }
      await this.hibernateWorld(worldId)
    }
    if (!this.runtimeDisposed) {
      await this.effectRuntime.runPromise(
        FiberMap.clear(this.worldLoops).pipe(
          Effect.andThen(Scope.close(this.managerScope, Exit.void))
        )
      )
      this.runtimeDisposed = true
      await this.effectRuntime.dispose()
    }
    this.twitch.disconnectAll()
    return { flushedWorlds: ids.length }
  }

  private broadcast(runtime: ActiveWorldRuntime, msg: ServerWireMessage): void {
    const raw = JSON.stringify(msg)
    for (const sess of runtime.sessions.values()) {
      if (sess.ws && sess.ws.readyState === 1) {
        try {
          sess.ws.send(raw)
        } catch (err) {
          logWorldDebug(`broadcast:${runtime.worldId}`, err)
        }
      }
    }
  }

  private sendWs(ws: WebSocket, msg: ServerWireMessage): void {
    if (ws.readyState !== 1) return
    try {
      ws.send(JSON.stringify(msg))
    } catch (err) {
      logWorldDebug("sendWs", err)
    }
  }

  private generateInviteCode(): string {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    let code = ""
    const bytes = crypto.randomBytes(6)
    for (let i = 0; i < 6; i++) {
      code += alphabet[bytes[i]! % alphabet.length]!
    }
    return code
  }
}
