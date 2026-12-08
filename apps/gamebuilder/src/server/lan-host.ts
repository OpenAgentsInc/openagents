/**
 * Local LAN World Host & UDP Multicast / DNS-SD-style Discovery Service.
 *
 * Zero internet dependency and zero port forwarding: binds directly to the local
 * network interface, advertises active worlds over UDP multicast (with graceful
 * fallback in restricted sandboxes), and runs the exact same authoritative
 * `@openagentsinc/worlds` rules & wire protocol over HTTP + WebSocket.
 */

import crypto from "node:crypto"
import dgram from "node:dgram"
import fs from "node:fs"
import fsp from "node:fs/promises"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { Clock, Data, Duration, Effect, Exit, FiberMap, Layer, ManagedRuntime, Schedule, Schema, Scope } from "effect"
import { WebSocketServer, type WebSocket } from "ws"
import { recordNonFatalError } from "../nonfatal.ts"
import {
  LAN_PROTOCOL_VERSION,
  createLanTransportMetadata,
  isPrivateLanHost,
  type LanTransportMetadata
} from "@openagentsinc/effect-3d/sim"
import {
  ClientWireMessageSchema,
  DEFAULT_CONTENT_PACK,
  encodeE3dWorldZip,
  fromWorldSnapshot,
  getActorRole,
  isActorBanned,
  isAdminRole,
  renderQrSvg,
  type WorldContentPack,
  type WorldSnapshot
} from "@openagentsinc/worlds"
import { createMemoryDb, type WorldsDb } from "./db.ts"
import { createDiskBlobStore, type WorldBlobStore } from "./gcs.ts"
import { WorldManager } from "./world-manager.ts"

export const LAN_DISCOVERY_SERVICE_TYPE = "_oa-world._tcp.local"
export const DEFAULT_LAN_MULTICAST_ADDR = "239.255.77.77"
export const DEFAULT_LAN_MULTICAST_PORT = 41234
export const DEFAULT_LAN_BEACON_INTERVAL_MS = 2_000
export const DEFAULT_LAN_PEER_TTL_MS = 8_000

export const LanWorldBeaconPayloadSchema = Schema.Struct({
  worldId: Schema.String,
  worldName: Schema.String,
  hostName: Schema.String,
  inviteCode: Schema.String,
  lanUrl: Schema.String,
  wsUrl: Schema.String,
  playerCount: Schema.Number,
  seed: Schema.String,
  protocolVersion: Schema.Number
})
export type LanWorldBeaconPayload = typeof LanWorldBeaconPayloadSchema.Type

export interface LanWorldBeacon extends LanWorldBeaconPayload {
  readonly lastSeenMs: number
  readonly sourceAddress?: string | undefined
}

const LanBeaconPacketSchema = Schema.Struct({
  service: Schema.Literal(LAN_DISCOVERY_SERVICE_TYPE),
  kind: Schema.Literals(["announce", "bye", "query"]),
  senderId: Schema.String,
  sentAtMs: Schema.Number,
  world: Schema.optional(LanWorldBeaconPayloadSchema)
})
type LanBeaconPacket = typeof LanBeaconPacketSchema.Type

export type LanDiscoveryTransportMode =
  | "stopped"
  | "udp-multicast"
  | "udp-unicast"
  | "memory-fallback"

export interface LanDiscoveryOptions {
  readonly multicastAddress?: string | undefined
  readonly port?: number | undefined
  readonly bindAddress?: string | undefined
  readonly multicastInterface?: string | undefined
  readonly beaconIntervalMs?: number | undefined
  readonly peerTtlMs?: number | undefined
  readonly pruneIntervalMs?: number | undefined
  readonly includeSelf?: boolean | undefined
  readonly unicastTargets?: ReadonlyArray<string> | undefined
  readonly now?: (() => number) | undefined
}

export interface LanHostInfo extends LanWorldBeaconPayload {
  readonly ok: true
  readonly mode: "lan"
  readonly lanIp: string
  readonly port: number
  readonly qrSvg: string
  readonly accessState: string
  readonly contentPackId: string
  readonly transportMetadata: LanTransportMetadata
}

export interface LanWorldHostOptions {
  readonly host?: string | undefined
  readonly port?: number | undefined
  readonly advertiseIp?: string | undefined
  readonly worldName?: string | undefined
  readonly seed?: string | undefined
  readonly hostName?: string | undefined
  readonly ownerActorId?: string | undefined
  readonly ownerPubKey?: string | undefined
  readonly starterTemplateId?: string | undefined
  readonly snapshot?: WorldSnapshot | undefined
  readonly contentPack?: WorldContentPack | undefined
  readonly storageDir?: string | undefined
  readonly staticDir?: string | undefined
  readonly enableDiscovery?: boolean | undefined
  readonly discovery?: LanDiscoveryService | undefined
  readonly discoveryOptions?: LanDiscoveryOptions | undefined
  readonly reconnectHoldMs?: number | undefined
  readonly idleFlushMs?: number | undefined
}

export interface LanWorldHostHandle {
  readonly worldId: string
  readonly worldName: string
  readonly hostName: string
  readonly inviteCode: string
  readonly lanIp: string
  readonly port: number
  readonly lanUrl: string
  readonly wsUrl: string
  readonly qrSvg: string
  readonly protocolVersion: number
  readonly transportMetadata: LanTransportMetadata
  readonly server: http.Server
  readonly wss: WebSocketServer
  readonly manager: WorldManager
  readonly db: WorldsDb
  readonly discovery: LanDiscoveryService | null
  readonly getInfo: () => LanHostInfo
  readonly getSnapshot: () => Promise<WorldSnapshot>
  readonly getPlayerCount: () => number
  readonly close: () => Promise<void>
}

// Process-local fallback bus used ONLY when OS sandboxing forbids UDP socket binding.
type FallbackBusListener = (packet: LanBeaconPacket) => void
const fallbackBuses = new Map<string, Set<FallbackBusListener>>()

const getFallbackBus = (key: string): Set<FallbackBusListener> => {
  let set = fallbackBuses.get(key)
  if (!set) {
    set = new Set()
    fallbackBuses.set(key, set)
  }
  return set
}

/**
 * Resolves the preferred local LAN IPv4 address for advertising `http://<lan-ip>:<port>`.
 * Prefers RFC1918 private Wi-Fi/Ethernet interfaces and falls back to `127.0.0.1`.
 */
export const resolveLocalLanIp = (preferredHost?: string): string => {
  const trimmed = preferredHost?.trim()
  if (trimmed && trimmed !== "0.0.0.0" && trimmed !== "::" && trimmed !== "*") {
    return trimmed
  }
  const nets = os.networkInterfaces()
  let fallbackIpv4: string | null = null
  for (const entries of Object.values(nets)) {
    if (!entries) continue
    for (const info of entries) {
      if (info.family !== "IPv4" || info.internal) continue
      if (isPrivateLanHost(info.address)) {
        return info.address
      }
      if (!fallbackIpv4) fallbackIpv4 = info.address
    }
  }
  return fallbackIpv4 ?? "127.0.0.1"
}

/**
 * Zero-disk in-memory snapshot store so LAN hosting leaves no temporary files behind
 * and never touches GCS or external metadata endpoints.
 */
export const createMemoryBlobStore = (): WorldBlobStore => {
  const snapshots = new Map<string, WorldSnapshot>()
  const objects = new Map<string, string>()
  const binaries = new Map<string, Uint8Array>()

  return {
    kind: "disk",
    bucketOrDir: "memory://lan",
    saveSnapshot: async (snapshot) => {
      const worldId = snapshot.manifest.worldId
      const chunksJson = JSON.stringify({
        seed: snapshot.manifest.seed,
        pieces: snapshot.pieces,
        chests: snapshot.chests
      })
      const chunkSha256 = crypto.createHash("sha256").update(chunksJson, "utf8").digest("hex")
      const snapshotKey = `worlds/${worldId}/snapshots/rev-${snapshot.manifest.worldRev}.json`
      const cloned = structuredClone(snapshot)
      snapshots.set(worldId, cloned)
      objects.set(snapshotKey, JSON.stringify(cloned))
      return { snapshotKey, chunkSha256 }
    },
    loadLatestSnapshot: async (worldId) => {
      const snap = snapshots.get(worldId)
      return snap ? structuredClone(snap) : null
    },
    loadObjectJson: async <T>(key: string): Promise<T | null> => {
      const raw = objects.get(key)
      return raw ? (JSON.parse(raw) as T) : null
    },
    saveObjectJson: async (key: string, value: unknown) => {
      const text = JSON.stringify(value)
      objects.set(key, text)
      const sha256 = crypto.createHash("sha256").update(text, "utf8").digest("hex")
      return { key, sizeBytes: Buffer.byteLength(text, "utf8"), sha256 }
    },
    deleteObject: async (key: string) => {
      objects.delete(key)
    },
    saveBinaryBlob: async (key: string, bytes: Uint8Array) => {
      binaries.set(key, new Uint8Array(bytes))
    },
    loadBinaryBlob: async (key: string): Promise<Uint8Array | null> => {
      const raw = binaries.get(key)
      return raw ? new Uint8Array(raw) : null
    }
  }
}

class LanHostIoError extends Data.TaggedError("LanHostIoError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const bindUdpSocketEffect = (
  sock: dgram.Socket,
  port: number,
  bindAddress?: string
): Effect.Effect<void, LanHostIoError> =>
  Effect.callback<void, LanHostIoError>((resume) => {
    let settled = false
    const cleanup = (): void => {
      sock.off("error", onErr)
      sock.off("listening", onListening)
    }
    const onErr = (err: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(Effect.fail(new LanHostIoError({ message: err.message, cause: err })))
    }
    const onListening = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(Effect.void)
    }
    sock.once("error", onErr)
    sock.once("listening", onListening)
    if (bindAddress) {
      sock.bind(port, bindAddress)
    } else {
      sock.bind(port)
    }
    return Effect.gen(function*() {
      settled = true
      cleanup()
      yield* Effect.try({
        try: () => {
          sock.close()
        },
        catch: (err) =>
          new LanHostIoError({
            message: err instanceof Error ? err.message : String(err),
            cause: err
          })
      }).pipe(
        Effect.catch((err) =>
          Effect.logDebug(`[gamebuilder] UDP socket close on bind interrupt ignored: ${err.message}`)
        )
      )
    })
  })

const closeUdpSocketEffect = (sock: dgram.Socket): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    let settled = false
    const done = (): void => {
      if (settled) return
      settled = true
      resume(Effect.void)
    }
    try {
      sock.close(done)
    } catch (err) {
      recordNonFatalError("gamebuilder/lan-host", err, "udp-socket-close")
      done()
    }
    return Effect.sync(() => {
      settled = true
    })
  })

const listenHttpServerEffect = (
  server: http.Server,
  port: number,
  host: string
): Effect.Effect<void, LanHostIoError> =>
  Effect.callback<void, LanHostIoError>((resume) => {
    let settled = false
    const cleanup = (): void => {
      server.off("error", onError)
      server.off("listening", onListening)
    }
    const onError = (err: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(Effect.fail(new LanHostIoError({ message: err.message, cause: err })))
    }
    const onListening = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(Effect.void)
    }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen(port, host)
    return Effect.gen(function*() {
      settled = true
      cleanup()
      yield* Effect.try({
        try: () => {
          server.close()
        },
        catch: (err) =>
          new LanHostIoError({
            message: err instanceof Error ? err.message : String(err),
            cause: err
          })
      }).pipe(
        Effect.catch((err) =>
          Effect.logDebug(
            `[gamebuilder] LAN HTTP server close on listen interrupt ignored: ${err.message}`
          )
        )
      )
    })
  })

const closeWebSocketServerEffect = (wss: WebSocketServer): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    let settled = false
    const done = (): void => {
      if (settled) return
      settled = true
      resume(Effect.void)
    }
    wss.close(done)
    return Effect.sync(() => {
      settled = true
    })
  })

const closeHttpServerEffect = (server: http.Server): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    let settled = false
    const done = (): void => {
      if (settled) return
      settled = true
      resume(Effect.void)
    }
    server.close(done)
    return Effect.sync(() => {
      settled = true
    })
  })

/**
 * UDP Multicast / DNS-SD-style LAN Beacon & Peer Discovery Listener.
 *
 * Advertises local LAN worlds on `_oa-world._tcp.local`, answers discovery probes,
 * listens for peer announcements, and prunes stale worlds after `peerTtlMs`.
 */
export class LanDiscoveryService {
  readonly multicastAddress: string
  readonly port: number
  readonly bindAddress: string | undefined
  readonly multicastInterface: string | undefined
  readonly beaconIntervalMs: number
  readonly peerTtlMs: number
  readonly pruneIntervalMs: number
  readonly includeSelf: boolean
  readonly senderId: string

  private readonly effectRuntime = ManagedRuntime.make(Layer.empty)
  private readonly unicastTargets: ReadonlyArray<string>
  private readonly nowFn: () => number
  private readonly advertised = new Map<string, LanWorldBeaconPayload>()
  private readonly peers = new Map<string, LanWorldBeacon>()
  private readonly listeners = new Set<(peers: ReadonlyArray<LanWorldBeacon>) => void>()
  private socket: dgram.Socket | null = null
  private loopScope: Scope.Closeable | null = null
  private loopFibers: FiberMap.FiberMap<string, unknown, never> | null = null
  private fallbackUnsub: (() => void) | null = null
  private mode: LanDiscoveryTransportMode = "stopped"

  constructor(options: LanDiscoveryOptions = {}) {
    this.multicastAddress = options.multicastAddress ?? DEFAULT_LAN_MULTICAST_ADDR
    this.port = options.port ?? DEFAULT_LAN_MULTICAST_PORT
    this.bindAddress = options.bindAddress
    this.multicastInterface = options.multicastInterface
    this.beaconIntervalMs = Math.max(25, options.beaconIntervalMs ?? DEFAULT_LAN_BEACON_INTERVAL_MS)
    this.peerTtlMs = Math.max(50, options.peerTtlMs ?? DEFAULT_LAN_PEER_TTL_MS)
    this.pruneIntervalMs = Math.max(
      25,
      options.pruneIntervalMs ?? Math.min(1_000, Math.floor(this.peerTtlMs / 2))
    )
    this.includeSelf = options.includeSelf ?? false
    this.unicastTargets = options.unicastTargets ?? []
    this.nowFn = options.now ?? (() => Date.now())
    this.senderId = `lan_${crypto.randomBytes(6).toString("hex")}`
  }

  getTransportMode(): LanDiscoveryTransportMode {
    return this.mode
  }

  subscribe(listener: (peers: ReadonlyArray<LanWorldBeacon>) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  startEffect(): Effect.Effect<void> {
    const self = this
    return Effect.gen(function* () {
      if (self.mode !== "stopped") return

      const bindResult = yield* Effect.gen(function* () {
        const sock = dgram.createSocket({ type: "udp4", reuseAddr: true })
        self.socket = sock

        sock.on("error", (err) => {
          recordNonFatalError("gamebuilder/lan-discovery", err, "udp-socket-error")
        })

        sock.on("message", (buf, rinfo) => {
          self.handleRawDatagram(buf, rinfo.address)
        })

        yield* bindUdpSocketEffect(sock, self.port, self.bindAddress)

        let multicastOk = false
        try {
          sock.setBroadcast(true)
        } catch (err) {
          yield* Effect.logDebug(
            `[gamebuilder] LAN setBroadcast skipped: ${err instanceof Error ? err.message : String(err)}`
          )
        }
        try {
          sock.setMulticastTTL(1)
          sock.setMulticastLoopback(true)
          if (self.multicastInterface) {
            sock.addMembership(self.multicastAddress, self.multicastInterface)
            sock.setMulticastInterface(self.multicastInterface)
          } else {
            try {
              sock.addMembership(self.multicastAddress)
            } catch {
              sock.addMembership(self.multicastAddress, "127.0.0.1")
              sock.setMulticastInterface("127.0.0.1")
            }
          }
          multicastOk = true
        } catch (err) {
          yield* Effect.logDebug(
            `[gamebuilder] LAN multicast membership unavailable; falling back to unicast: ${err instanceof Error ? err.message : String(err)}`
          )
          multicastOk = false
        }

        return multicastOk ? ("udp-multicast" as const) : ("udp-unicast" as const)
      }).pipe(
        Effect.catch((err) =>
          Effect.gen(function* () {
            yield* Effect.logDebug(
              `[gamebuilder] LAN UDP bind unavailable (${err.message}); using memory fallback bus`
            )
            if (self.socket) {
              const oldSock = self.socket
              self.socket = null
              yield* closeUdpSocketEffect(oldSock)
            }
            const key = `${self.multicastAddress}:${self.port}`
            const bus = getFallbackBus(key)
            const handler: FallbackBusListener = (packet) => {
              self.handlePacket(packet, "127.0.0.1")
            }
            bus.add(handler)
            self.fallbackUnsub = () => {
              bus.delete(handler)
              if (bus.size === 0) fallbackBuses.delete(key)
            }
            return "memory-fallback" as const
          })
        )
      )

      self.mode = bindResult

      const loopScope = yield* Scope.make()
      const loopFibers = yield* FiberMap.make<string, unknown, never>().pipe(
        Scope.provide(loopScope)
      )
      self.loopScope = loopScope
      self.loopFibers = loopFibers

      const beaconInterval = Duration.millis(self.beaconIntervalMs)
      const pruneInterval = Duration.millis(self.pruneIntervalMs)

      yield* FiberMap.run(
        loopFibers,
        "beacon",
        Effect.sleep(beaconInterval).pipe(
          Effect.andThen(
            Effect.repeat(
              Effect.gen(function* () {
                const nowMs = yield* Clock.currentTimeMillis
                self.broadcastAllAdvertised(nowMs)
              }),
              Schedule.spaced(beaconInterval)
            )
          )
        )
      )

      yield* FiberMap.run(
        loopFibers,
        "prune",
        Effect.sleep(pruneInterval).pipe(
          Effect.andThen(
            Effect.repeat(
              Effect.gen(function* () {
                const nowMs = yield* Clock.currentTimeMillis
                self.pruneStale(nowMs)
              }),
              Schedule.spaced(pruneInterval)
            )
          )
        )
      )

      const nowMs = yield* Clock.currentTimeMillis
      if (self.advertised.size > 0) {
        self.broadcastAllAdvertised(nowMs)
      }
      self.sendQuery(nowMs)
    })
  }

  async start(): Promise<void> {
    await this.effectRuntime.runPromise(this.startEffect())
  }

  advertise(beacon: LanWorldBeaconPayload, nowMs = this.nowFn()): void {
    const validated = Schema.decodeUnknownSync(LanWorldBeaconPayloadSchema)(beacon)
    this.advertised.set(validated.worldId, validated)
    if (this.includeSelf) {
      this.peers.set(validated.worldId, { ...validated, lastSeenMs: nowMs })
      this.emitChange(nowMs)
    }
    if (this.mode !== "stopped") {
      this.sendPacket({
        service: LAN_DISCOVERY_SERVICE_TYPE,
        kind: "announce",
        senderId: this.senderId,
        sentAtMs: nowMs,
        world: validated
      })
    }
  }

  updateAdvertised(
    worldId: string,
    patch: Partial<Omit<LanWorldBeaconPayload, "worldId">>
  ): void {
    const existing = this.advertised.get(worldId)
    if (!existing) return
    this.advertise({ ...existing, ...patch, worldId })
  }

  unadvertise(worldId: string, sendBye = true, nowMs = this.nowFn()): void {
    const existing = this.advertised.get(worldId)
    if (!existing) return
    this.advertised.delete(worldId)
    if (this.includeSelf && this.peers.delete(worldId)) {
      this.emitChange(nowMs)
    }
    if (sendBye && this.mode !== "stopped") {
      this.sendPacket({
        service: LAN_DISCOVERY_SERVICE_TYPE,
        kind: "bye",
        senderId: this.senderId,
        sentAtMs: nowMs,
        world: existing
      })
    }
  }

  sendQuery(nowMs = this.nowFn()): void {
    if (this.mode === "stopped") return
    this.sendPacket({
      service: LAN_DISCOVERY_SERVICE_TYPE,
      kind: "query",
      senderId: this.senderId,
      sentAtMs: nowMs
    })
  }

  pruneStale(nowMs = this.nowFn()): number {
    let removed = 0
    for (const [worldId, peer] of this.peers.entries()) {
      if (this.includeSelf && this.advertised.has(worldId)) continue
      if (nowMs - peer.lastSeenMs > this.peerTtlMs) {
        this.peers.delete(worldId)
        removed += 1
      }
    }
    if (removed > 0) this.emitChange(nowMs)
    return removed
  }

  listPeers(nowMs = this.nowFn()): ReadonlyArray<LanWorldBeacon> {
    this.pruneStale(nowMs)
    return Array.from(this.peers.values()).sort((a, b) => b.lastSeenMs - a.lastSeenMs)
  }

  stopEffect(options: { readonly sendBye?: boolean | undefined } = {}): Effect.Effect<void> {
    const self = this
    return Effect.gen(function* () {
      if (self.mode === "stopped") return
      const shouldSendBye = options.sendBye ?? true
      const nowMs = yield* Clock.currentTimeMillis

      if (shouldSendBye) {
        for (const world of self.advertised.values()) {
          self.sendPacket({
            service: LAN_DISCOVERY_SERVICE_TYPE,
            kind: "bye",
            senderId: self.senderId,
            sentAtMs: nowMs,
            world
          })
        }
      }

      const fibers = self.loopFibers
      self.loopFibers = null
      if (fibers) {
        yield* FiberMap.clear(fibers)
      }
      const scope = self.loopScope
      self.loopScope = null
      if (scope) {
        yield* Scope.close(scope, Exit.void)
      }
      if (self.fallbackUnsub) {
        self.fallbackUnsub()
        self.fallbackUnsub = null
      }

      const sock = self.socket
      self.socket = null
      self.mode = "stopped"

      if (sock) {
        yield* closeUdpSocketEffect(sock)
      }
    })
  }

  async stop(options: { readonly sendBye?: boolean | undefined } = {}): Promise<void> {
    await this.effectRuntime.runPromise(this.stopEffect(options))
  }

  private broadcastAllAdvertised(nowMs = this.nowFn()): void {
    for (const world of this.advertised.values()) {
      this.sendPacket({
        service: LAN_DISCOVERY_SERVICE_TYPE,
        kind: "announce",
        senderId: this.senderId,
        sentAtMs: nowMs,
        world
      })
    }
  }

  private sendPacket(packet: LanBeaconPacket): void {
    if (this.mode === "memory-fallback") {
      const key = `${this.multicastAddress}:${this.port}`
      const bus = fallbackBuses.get(key)
      if (!bus) return
      for (const listener of bus) {
        try {
          listener(packet)
        } catch (err) {
          recordNonFatalError("gamebuilder/lan-discovery", err, "fallback-bus-listener")
        }
      }
      return
    }

    if (!this.socket) return
    const payload = Buffer.from(JSON.stringify(packet), "utf8")
    const targets = new Set<string>()
    if (this.mode === "udp-multicast") {
      targets.add(this.multicastAddress)
    } else {
      targets.add("127.0.0.1")
    }
    for (const target of this.unicastTargets) {
      targets.add(target)
    }

    for (const addr of targets) {
      try {
        this.socket.send(payload, 0, payload.byteLength, this.port, addr)
      } catch (err) {
        recordNonFatalError("gamebuilder/lan-discovery", err, `udp-send:${addr}`)
      }
    }
  }

  private handleRawDatagram(buf: Buffer, sourceAddress: string): void {
    try {
      const raw = JSON.parse(buf.toString("utf8")) as unknown
      const packet = Schema.decodeUnknownSync(LanBeaconPacketSchema)(raw)
      this.handlePacket(packet, sourceAddress)
    } catch (err) {
      recordNonFatalError("gamebuilder/lan-discovery", err, `malformed-datagram:${sourceAddress}`)
    }
  }

  private handlePacket(packet: LanBeaconPacket, sourceAddress: string): void {
    if (packet.senderId === this.senderId && !this.includeSelf) return

    if (packet.kind === "query") {
      if (this.advertised.size > 0 && packet.senderId !== this.senderId) {
        this.broadcastAllAdvertised(packet.sentAtMs)
      }
      return
    }

    if (!packet.world) return

    if (packet.kind === "bye") {
      if (this.peers.delete(packet.world.worldId)) {
        this.emitChange(packet.sentAtMs)
      }
      return
    }

    const seenMs = Number.isFinite(packet.sentAtMs) ? packet.sentAtMs : this.nowFn()
    this.peers.set(packet.world.worldId, {
      ...packet.world,
      lastSeenMs: seenMs,
      sourceAddress
    })
    this.emitChange(seenMs)
  }

  private emitChange(nowMs = this.nowFn()): void {
    const snapshot = this.listPeers(nowMs)
    for (const listener of this.listeners) {
      try {
        listener(snapshot)
      } catch (err) {
        recordNonFatalError("gamebuilder/lan-discovery", err, "peer-listener")
      }
    }
  }
}

const readJsonBody = async (
  req: http.IncomingMessage,
  maxBytes = 2 * 1024 * 1024
): Promise<Record<string, unknown>> => {
  const chunks: Array<Buffer> = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.byteLength
    if (total > maxBytes) throw new Error("Request body too large")
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString("utf8").trim()
  if (!text) return {}
  return JSON.parse(text) as Record<string, unknown>
}

const sendJson = (res: http.ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS"
  })
  res.end(JSON.stringify(body))
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

const renderLanJoinHtml = (info: LanHostInfo): string => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(info.worldName)} — LAN Host</title>
</head>
<body>
  <main>
    <h1>${escapeHtml(info.worldName)}</h1>
    <p>Host: ${escapeHtml(info.hostName)} · Code: ${escapeHtml(info.inviteCode)}</p>
    <div>${info.qrSvg}</div>
    <p>URL: <a href="${escapeHtml(info.lanUrl)}">${escapeHtml(info.lanUrl)}</a></p>
    <p>WebSocket: <code>${escapeHtml(info.wsUrl)}</code></p>
  </main>
</body>
</html>`

/**
 * Starts a self-contained local LAN authoritative World Host serving `@openagentsinc/worlds`
 * `rules.ts` and `protocol.ts` over HTTP + WebSocket with zero internet dependency.
 */
export const startLanWorldHost = async (
  options: LanWorldHostOptions = {}
): Promise<LanWorldHostHandle> => {
  const contentPack = options.contentPack ?? DEFAULT_CONTENT_PACK
  const db: WorldsDb = createMemoryDb()
  await db.init()

  const blobs: WorldBlobStore = options.storageDir
    ? createDiskBlobStore(options.storageDir)
    : createMemoryBlobStore()

  const manager = new WorldManager({
    db,
    blobs,
    contentPack,
    reconnectHoldMs: options.reconnectHoldMs ?? 60_000,
    idleFlushMs: options.idleFlushMs ?? 60 * 60 * 1000
  })

  const ownerActorId =
    options.ownerActorId ??
    options.snapshot?.manifest.ownerActorId ??
    `lan_host_${crypto.randomBytes(4).toString("hex")}`
  const hostName =
    options.hostName?.trim() ||
    options.snapshot?.manifest.ownerName ||
    os.hostname().replace(/\.local$/i, "") ||
    "LAN Host"

  const initialSnapshot = await manager.publishOrCreateWorld({
    snapshot: options.snapshot,
    name: options.worldName ?? options.snapshot?.manifest.name ?? contentPack.defaultWorldName,
    seed: options.seed ?? options.snapshot?.manifest.seed ?? contentPack.defaultSeed,
    ownerActorId,
    ownerName: hostName,
    ownerPubKey: options.ownerPubKey ?? `ed25519:${ownerActorId}`,
    starterTemplateId: options.starterTemplateId
  })

  const worldId = initialSnapshot.manifest.worldId
  const inviteCode = initialSnapshot.manifest.inviteCode
  const worldName = initialSnapshot.manifest.name
  const seed = initialSnapshot.manifest.seed

  await manager.ensureWorldLoaded(worldId)

  const connectedActors = new Set<string>()
  const getPlayerCount = (): number => connectedActors.size

  let lanIp = resolveLocalLanIp(options.advertiseIp ?? options.host)
  let actualPort = options.port ?? 0
  let lanUrl = ""
  let wsUrl = ""
  let qrSvg = ""
  let transportMetadata: LanTransportMetadata

  const ownedDiscovery =
    options.enableDiscovery === false
      ? null
      : options.discovery
        ? null
        : new LanDiscoveryService(options.discoveryOptions)
  const discovery = options.enableDiscovery === false ? null : (options.discovery ?? ownedDiscovery)

  const getBeaconPayload = (): LanWorldBeaconPayload => ({
    worldId,
    worldName,
    hostName,
    inviteCode,
    lanUrl,
    wsUrl,
    playerCount: getPlayerCount(),
    seed,
    protocolVersion: LAN_PROTOCOL_VERSION
  })

  const getInfo = (): LanHostInfo => ({
    ok: true,
    mode: "lan",
    ...getBeaconPayload(),
    lanIp,
    port: actualPort,
    qrSvg,
    accessState: initialSnapshot.manifest.accessState,
    contentPackId: contentPack.id,
    transportMetadata
  })

  const syncBeacon = () => {
    if (!discovery) return
    discovery.advertise(getBeaconPayload())
  }

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url ?? "/", `http://${req.headers.host ?? `${lanIp}:${actualPort}`}`)
      const pathname = urlObj.pathname
      const method = req.method ?? "GET"

      if (method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Headers": "Content-Type, Authorization",
          "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS"
        })
        res.end()
        return
      }

      if ((method === "GET" || method === "HEAD") && (pathname === "/healthz" || pathname === "/api/health")) {
        sendJson(res, 200, {
          ok: true,
          service: "openagents-gamebuilder-lan",
          mode: "lan",
          worldId,
          playerCount: getPlayerCount()
        })
        return
      }

      if (method === "GET" && pathname === "/api/content-pack") {
        sendJson(res, 200, { contentPack })
        return
      }

      if (method === "GET" && pathname === "/api/lan/info") {
        const snap = await manager.getWorldSnapshot(worldId)
        sendJson(res, 200, {
          ...getInfo(),
          accessState: snap?.manifest.accessState ?? initialSnapshot.manifest.accessState
        })
        return
      }

      if (method === "GET" && (pathname === "/api/lan/peers" || pathname === "/api/lan/worlds")) {
        const discovered = discovery ? discovery.listPeers() : []
        const byId = new Map<string, LanWorldBeacon>()
        for (const p of discovered) byId.set(p.worldId, p)
        byId.set(worldId, { ...getBeaconPayload(), lastSeenMs: Date.now() })
        const peers = Array.from(byId.values())
        sendJson(res, 200, { peers, worlds: peers })
        return
      }

      if (method === "GET" && (pathname === "/api/lan/qr" || pathname === "/api/lan/qr.svg")) {
        res.writeHead(200, {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": "*"
        })
        res.end(qrSvg)
        return
      }

      const invitePathMatch = /^\/j\/([A-Za-z0-9_-]+)$/.exec(pathname)
      if (method === "GET" && invitePathMatch) {
        const code = invitePathMatch[1]!
        const world = await db.getWorldByInviteCode(code)
        if (!world) {
          sendJson(res, 404, { error: "Invite code not found" })
          return
        }
        const wantsJson =
          urlObj.searchParams.get("format") === "json" ||
          (req.headers.accept?.includes("application/json") ?? false)
        if (wantsJson) {
          sendJson(res, 200, { ok: true, world, info: getInfo() })
          return
        }
        const indexHtml = options.staticDir ? path.join(options.staticDir, "index.html") : null
        const hasIndexHtml = indexHtml
          ? await fsp
              .access(indexHtml)
              .then(() => true)
              .catch(() => false)
          : false
        if (indexHtml && hasIndexHtml) {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" })
          fs.createReadStream(indexHtml).pipe(res)
          return
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
        res.end(renderLanJoinHtml(getInfo()))
        return
      }

      const apiInviteMatch = /^\/api\/invites\/([A-Za-z0-9_-]+)$/.exec(pathname)
      if (method === "GET" && apiInviteMatch) {
        const world = await db.getWorldByInviteCode(apiInviteMatch[1]!)
        if (!world) {
          sendJson(res, 404, { error: "Invite code not found" })
          return
        }
        sendJson(res, 200, { world, lanUrl, wsUrl })
        return
      }

      const worldSubMatch = /^\/api\/worlds\/([^/]+)(?:\/([^/]+))?$/.exec(pathname)
      if (worldSubMatch) {
        const reqWorldId = decodeURIComponent(worldSubMatch[1]!)
        const sub = worldSubMatch[2]

        if (method === "GET" && !sub) {
          const snap = await manager.getWorldSnapshot(reqWorldId)
          if (!snap) {
            sendJson(res, 404, { error: "World not found" })
            return
          }
          sendJson(res, 200, { snapshot: snap, lan: getInfo() })
          return
        }

        if (method === "GET" && sub === "download") {
          const snap = await manager.getWorldSnapshot(reqWorldId)
          if (!snap) {
            sendJson(res, 404, { error: "World not found" })
            return
          }
          const zipBytes = encodeE3dWorldZip(snap)
          const safeName = snap.manifest.name.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 40) || reqWorldId
          res.writeHead(200, {
            "Content-Type": "application/zip",
            "Content-Disposition": `attachment; filename="${safeName}.e3dworld.zip"`,
            "Content-Length": zipBytes.byteLength,
            "Access-Control-Allow-Origin": "*"
          })
          res.end(Buffer.from(zipBytes))
          return
        }

        if (method === "GET" && sub === "audit") {
          const targetId = urlObj.searchParams.get("targetId") ?? undefined
          const actorId = urlObj.searchParams.get("actorId") ?? undefined
          const limit = Number(urlObj.searchParams.get("limit") ?? 50)
          const entries = await db.queryAuditLog(reqWorldId, { targetId, actorId, limit })
          sendJson(res, 200, { entries })
          return
        }

        if (method === "POST" && sub === "join") {
          const body = await readJsonBody(req)
          const actorId = String(body.actorId ?? `guest_${crypto.randomBytes(4).toString("hex")}`)
          const pubKey = String(body.pubKey ?? `ed25519:${actorId}`)
          const snap = await manager.getWorldSnapshot(reqWorldId)
          if (!snap) {
            sendJson(res, 404, { error: "World not found" })
            return
          }
          const simState = fromWorldSnapshot(snap)
          if (isActorBanned(simState, actorId, pubKey)) {
            sendJson(res, 403, { error: "Access denied.", code: "BANNED" })
            return
          }
          const role = getActorRole(simState, actorId)
          if (simState.manifest.accessState === "locked" && !isAdminRole(role)) {
            sendJson(res, 403, { error: "World is locked.", code: "WORLD_LOCKED" })
            return
          }
          await manager.ensureWorldLoaded(reqWorldId)
          sendJson(res, 200, {
            worldId: reqWorldId,
            actorId,
            role,
            mode: "lan",
            wsPath: `/ws/${encodeURIComponent(reqWorldId)}`,
            wsUrl
          })
          return
        }
      }

      sendJson(res, 404, { error: "Not found" })
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : "Internal server error" })
    }
  })

  const wss = new WebSocketServer({ noServer: true })

  server.on("upgrade", (req, socket, head) => {
    const urlObj = new URL(req.url ?? "/", `http://${req.headers.host ?? `${lanIp}:${actualPort}`}`)
    const match = /^\/ws\/([^/]+)$/.exec(urlObj.pathname)
    if (!match) {
      socket.destroy()
      return
    }
    const reqWorldId = decodeURIComponent(match[1]!)
    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      let boundActorId: string | null = null

      ws.on("message", async (raw) => {
        try {
          const parsed = JSON.parse(raw.toString("utf8"))
          const msg = Schema.decodeUnknownSync(ClientWireMessageSchema)(parsed)

          switch (msg.type) {
            case "Hello":
            case "Resume":
              boundActorId = msg.actorId
              await manager.handleClientConnect(reqWorldId, ws, msg)
              if (ws.readyState === 1) {
                connectedActors.add(msg.actorId)
                syncBeacon()
              }
              break
            case "Input":
              manager.handleClientInput(reqWorldId, msg.frame)
              break
            case "Command":
              await manager.handleClientCommand(reqWorldId, ws, msg.command)
              break
            case "AuditQuery":
              await manager.handleAuditQuery(reqWorldId, ws, msg.requestId, {
                targetId: msg.targetId,
                actorId: msg.actorId
              })
              break
            case "Ping":
              if (ws.readyState === 1) {
                ws.send(JSON.stringify({ type: "Pong", sentAtMs: msg.sentAtMs, serverTimeMs: Date.now() }))
              }
              break
          }
        } catch (err) {
          if (ws.readyState === 1) {
            ws.send(
              JSON.stringify({
                type: "CommandResult",
                commandId: "decode-error",
                ok: false,
                reason: err instanceof Error ? err.message : "Invalid wire frame"
              })
            )
          }
        }
      })

      ws.on("close", () => {
        if (boundActorId) {
          connectedActors.delete(boundActorId)
          manager.handleClientDisconnect(reqWorldId, boundActorId, ws)
          syncBeacon()
        }
      })
    })
  })

  const bindHost = options.host ?? "0.0.0.0"
  const bindPort = options.port ?? 0
  const hostRuntime = ManagedRuntime.make(Layer.empty)

  const started = await hostRuntime.runPromise(
    Effect.gen(function*() {
      yield* listenHttpServerEffect(server, bindPort, bindHost)
      const addr = server.address()
      actualPort = typeof addr === "object" && addr ? addr.port : bindPort
      lanIp = resolveLocalLanIp(options.advertiseIp ?? (bindHost === "0.0.0.0" ? undefined : bindHost))
      const meta = createLanTransportMetadata({
        hostAddress: lanIp,
        port: actualPort,
        worldId,
        inviteCode,
        protocolVersion: LAN_PROTOCOL_VERSION,
        discoveredVia: "multicast"
      })
      transportMetadata = meta
      lanUrl = meta.lanUrl ?? `http://${lanIp}:${actualPort}/j/${inviteCode}`
      wsUrl = meta.wsUrl
      qrSvg = renderQrSvg(lanUrl, 176)

      if (ownedDiscovery) {
        yield* ownedDiscovery.startEffect()
      }
      syncBeacon()
      return meta
    })
  )

  let closed = false
  return {
    worldId,
    worldName,
    hostName,
    inviteCode,
    lanIp,
    port: actualPort,
    lanUrl,
    wsUrl,
    qrSvg,
    protocolVersion: LAN_PROTOCOL_VERSION,
    transportMetadata: started,
    server,
    wss,
    manager,
    db,
    discovery,
    getInfo,
    getSnapshot: async () => (await manager.getWorldSnapshot(worldId)) ?? initialSnapshot,
    getPlayerCount,
    close: async () => {
      if (closed) return
      closed = true
      try {
        await hostRuntime.runPromise(
          Effect.gen(function*() {
            if (discovery) {
              discovery.unadvertise(worldId, true)
            }
            if (ownedDiscovery) {
              yield* ownedDiscovery.stopEffect({ sendBye: true })
            }
            yield* Effect.promise(() => manager.drainAll())
            yield* closeWebSocketServerEffect(wss)
            server.closeAllConnections?.()
            yield* closeHttpServerEffect(server)
            yield* Effect.promise(() => db.close())
          })
        )
      } finally {
        await hostRuntime.dispose()
      }
    }
  }
}
