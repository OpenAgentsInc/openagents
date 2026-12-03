/**
 * Swappable NetTransport Effect v4 service supporting:
 * - `MemoryTransportHub` / `MemoryTransportLayer` (offline solo loopback & instant Vitest multi-client tests)
 * - `WebSocketTransportLayer` (browser & Node 24 WebSocket with exponential reconnect + resume hook)
 */

import { Context, Effect, Layer, Schema } from "effect"

export class NetTransportError extends Schema.TaggedError<NetTransportError>()(
  "NetTransportError",
  {
    transport: Schema.String,
    reason: Schema.String
  }
) {}

export const NetEnvelopeSchema = Schema.Struct({
  channel: Schema.String,
  seq: Schema.Number,
  senderId: Schema.String,
  sentAtTick: Schema.Number,
  payload: Schema.Unknown
})
export type NetEnvelope = typeof NetEnvelopeSchema.Type

export type NetConnectionState = "disconnected" | "connecting" | "connected" | "reconnecting"

export type NetMessageListener = (envelope: NetEnvelope) => void
export type NetStateListener = (state: NetConnectionState) => void

export interface NetTransportService {
  readonly kind: "memory" | "websocket"
  readonly peerId: string
  readonly getState: () => NetConnectionState
  readonly send: (envelope: NetEnvelope) => Effect.Effect<void, NetTransportError>
  readonly onMessage: (listener: NetMessageListener) => () => void
  readonly onStateChange: (listener: NetStateListener) => () => void
  readonly disconnect: () => Effect.Effect<void>
  readonly reconnect: () => Effect.Effect<void, NetTransportError>
}

export class NetTransport extends Context.Service<NetTransport, NetTransportService>()(
  "@openagentsinc/effect-3d/NetTransport"
) {}

// ---- In-Memory Multi-Peer Transport Hub (Offline Solo + Instant Agent Tests) ----

interface QueuedDelivery {
  readonly targetPeerId: string
  readonly deliverAtStep: number
  readonly envelope: NetEnvelope
}

export interface MemoryEndpointOptions {
  /** Simulated delivery delay in hub steps (`0` = immediate synchronous delivery). */
  readonly latencySteps?: number | undefined
}

/**
 * Deterministic in-memory transport hub connecting 1..N clients and an optional authoritative host.
 * Supports simulated disconnects, reconnects, and latency without any sockets or wall-clock timers.
 */
export class MemoryTransportHub {
  private readonly peers = new Map<
    string,
    {
      connected: boolean
      latencySteps: number
      listeners: Set<NetMessageListener>
      stateListeners: Set<NetStateListener>
    }
  >()
  private readonly queue: Array<QueuedDelivery> = []
  private stepCount = 0

  createEndpoint(peerId: string, options: MemoryEndpointOptions = {}): NetTransportService {
    const entry = {
      connected: true,
      latencySteps: Math.max(0, Math.floor(options.latencySteps ?? 0)),
      listeners: new Set<NetMessageListener>(),
      stateListeners: new Set<NetStateListener>()
    }
    this.peers.set(peerId, entry)

    const notifyState = (state: NetConnectionState) => {
      for (const l of entry.stateListeners) l(state)
    }

    return {
      kind: "memory",
      peerId,
      getState: () => (entry.connected ? "connected" : "disconnected"),
      send: (envelope) =>
        Effect.suspend(() => {
          if (!entry.connected) {
            return Effect.fail(
              new NetTransportError({
                transport: "memory",
                reason: `Peer ${peerId} is disconnected`
              })
            )
          }
          // Broadcast to all other connected peers (or loopback if channel === "loopback")
          for (const [targetId, target] of this.peers.entries()) {
            const isSelf = targetId === peerId
            if (envelope.channel === "loopback") {
              if (!isSelf) continue
            } else if (envelope.channel.startsWith("to:")) {
              if (targetId !== envelope.channel.slice(3)) continue
            } else {
              if (isSelf) continue
            }
            if (!target.connected) continue
            const delay = Math.max(entry.latencySteps, target.latencySteps)
            const cloned = structuredClone(envelope)
            if (delay === 0) {
              for (const l of target.listeners) l(cloned)
            } else {
              this.queue.push({
                targetPeerId: targetId,
                deliverAtStep: this.stepCount + delay,
                envelope: cloned
              })
            }
          }
          return Effect.void
        }),
      onMessage: (listener) => {
        entry.listeners.add(listener)
        return () => {
          entry.listeners.delete(listener)
        }
      },
      onStateChange: (listener) => {
        entry.stateListeners.add(listener)
        return () => {
          entry.stateListeners.delete(listener)
        }
      },
      disconnect: () =>
        Effect.sync(() => {
          if (!entry.connected) return
          entry.connected = false
          notifyState("disconnected")
        }),
      reconnect: () =>
        Effect.sync(() => {
          if (entry.connected) return
          entry.connected = true
          notifyState("connected")
        })
    }
  }

  /** Flushes queued delayed packets for the current deterministic simulation step. */
  pump(): number {
    this.stepCount += 1
    let delivered = 0
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const item = this.queue[i]!
      if (item.deliverAtStep <= this.stepCount) {
        this.queue.splice(i, 1)
        const target = this.peers.get(item.targetPeerId)
        if (target && target.connected) {
          for (const l of target.listeners) l(item.envelope)
          delivered += 1
        }
      }
    }
    return delivered
  }

  /** Disconnects a peer cleanly (for drop/rejoin tests). */
  dropPeer(peerId: string): void {
    const entry = this.peers.get(peerId)
    if (!entry || !entry.connected) return
    entry.connected = false
    for (const l of entry.stateListeners) l("disconnected")
  }

  /** Reconnects a dropped peer. */
  restorePeer(peerId: string): void {
    const entry = this.peers.get(peerId)
    if (!entry || entry.connected) return
    entry.connected = true
    for (const l of entry.stateListeners) l("connected")
  }
}

export const MemoryTransportLayer = (
  hub: MemoryTransportHub,
  peerId: string,
  options?: MemoryEndpointOptions
): Layer.Layer<NetTransport> =>
  Layer.succeed(NetTransport, hub.createEndpoint(peerId, options))

// ---- WebSocket Transport Layer (Browser & Node 24) ----

export interface WebSocketLike {
  readonly readyState: number
  send: (data: string) => void
  close: (code?: number, reason?: string) => void
  onopen: ((ev: unknown) => void) | null
  onmessage: ((ev: { readonly data: unknown }) => void) | null
  onerror: ((ev: unknown) => void) | null
  onclose: ((ev: unknown) => void) | null
}

export interface WebSocketTransportOptions {
  readonly url: string
  readonly peerId: string
  readonly autoReconnect?: boolean | undefined
  readonly reconnectBaseMs?: number | undefined
  readonly maxReconnectMs?: number | undefined
  readonly createSocket?: ((url: string) => WebSocketLike) | undefined
  readonly onReconnected?: (() => void) | undefined
}

const WS_OPEN = 1

export const createWebSocketTransport = (
  options: WebSocketTransportOptions
): NetTransportService => {
  const listeners = new Set<NetMessageListener>()
  const stateListeners = new Set<NetStateListener>()
  const autoReconnect = options.autoReconnect ?? true
  const baseMs = options.reconnectBaseMs ?? 600
  const maxMs = options.maxReconnectMs ?? 8000

  let state: NetConnectionState = "disconnected"
  let socket: WebSocketLike | null = null
  let manualDisconnect = false
  let hasConnectedOnce = false
  let attempt = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null

  const setState = (next: NetConnectionState) => {
    if (state === next) return
    state = next
    for (const l of stateListeners) l(next)
  }

  const clearTimer = () => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  const scheduleReconnect = () => {
    if (!autoReconnect || manualDisconnect) return
    clearTimer()
    setState("reconnecting")
    const delay = Math.min(maxMs, Math.round(baseMs * Math.pow(1.6, attempt)))
    attempt += 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      openSocket()
    }, delay)
  }

  const openSocket = () => {
    clearTimer()
    manualDisconnect = false
    setState(hasConnectedOnce ? "reconnecting" : "connecting")
    const factory =
      options.createSocket ??
      ((url: string) => {
        const WsCtor = (globalThis as unknown as { WebSocket?: new (u: string) => WebSocketLike }).WebSocket
        if (!WsCtor) {
          throw new Error("Global WebSocket constructor unavailable")
        }
        return new WsCtor(url)
      })
    try {
      socket = factory(options.url)
    } catch {
      scheduleReconnect()
      return
    }

    socket.onopen = () => {
      const wasReconnect = hasConnectedOnce
      hasConnectedOnce = true
      attempt = 0
      setState("connected")
      if (wasReconnect) {
        options.onReconnected?.()
      }
    }

    socket.onmessage = (ev) => {
      try {
        const raw = typeof ev.data === "string" ? JSON.parse(ev.data) : ev.data
        const env = Schema.decodeUnknownSync(NetEnvelopeSchema)(raw)
        for (const l of listeners) l(env)
      } catch {
        // Ignore malformed frames cleanly rather than crashing client loop
      }
    }

    socket.onerror = () => {
      // onclose handles reconnect transition
    }

    socket.onclose = () => {
      socket = null
      if (manualDisconnect) {
        setState("disconnected")
      } else {
        scheduleReconnect()
      }
    }
  }

  openSocket()

  return {
    kind: "websocket",
    peerId: options.peerId,
    getState: () => state,
    send: (envelope) =>
      Effect.suspend(() => {
        if (!socket || socket.readyState !== WS_OPEN) {
          return Effect.fail(
            new NetTransportError({
              transport: "websocket",
              reason: `WebSocket not open (state=${state})`
            })
          )
        }
        try {
          socket.send(JSON.stringify(envelope))
          return Effect.void
        } catch (err) {
          return Effect.fail(
            new NetTransportError({
              transport: "websocket",
              reason: err instanceof Error ? err.message : String(err)
            })
          )
        }
      }),
    onMessage: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    onStateChange: (listener) => {
      stateListeners.add(listener)
      return () => {
        stateListeners.delete(listener)
      }
    },
    disconnect: () =>
      Effect.sync(() => {
        manualDisconnect = true
        clearTimer()
        if (socket) {
          try {
            socket.close(1000, "client disconnect")
          } catch {
            // ignore
          }
          socket = null
        }
        setState("disconnected")
      }),
    reconnect: () =>
      Effect.sync(() => {
        openSocket()
      })
  }
}

export const WebSocketTransportLayer = (
  options: WebSocketTransportOptions
): Layer.Layer<NetTransport> =>
  Layer.succeed(NetTransport, createWebSocketTransport(options))
