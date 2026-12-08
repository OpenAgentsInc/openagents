/**
 * Browser-safe LAN World Discovery, Manual IP / QR Join Parser, and
 * Seamless LAN-to-Cloud World Promotion Helper.
 */

import { Schema } from "effect"
import { isPrivateLanHost } from "@openagentsinc/effect-3d/sim"
import {
  WorldSnapshotSchema,
  renderQrSvg,
  type WorldSnapshot
} from "@openagentsinc/worlds"
import {
  defaultGameBuilderHttpBoundary,
  type GameBuilderHttpBoundary
} from "./http-client.ts"

export const LanDiscoveredWorldSchema = Schema.Struct({
  worldId: Schema.String,
  worldName: Schema.String,
  hostName: Schema.String,
  inviteCode: Schema.String,
  lanUrl: Schema.String,
  wsUrl: Schema.String,
  playerCount: Schema.Number,
  seed: Schema.String,
  protocolVersion: Schema.Number,
  lastSeenMs: Schema.optional(Schema.Number)
})
export type LanDiscoveredWorld = typeof LanDiscoveredWorldSchema.Type

export interface LanHostStartRequest {
  readonly snapshot?: WorldSnapshot | undefined
  readonly worldId?: string | undefined
  readonly name?: string | undefined
  readonly seed?: string | undefined
  readonly ownerActorId: string
  readonly ownerName: string
  readonly ownerPubKey?: string | undefined
  readonly host?: string | undefined
  readonly port?: number | undefined
}

export interface LanHostStartResponse {
  readonly ok: true
  readonly worldId: string
  readonly inviteCode: string
  readonly lanUrl: string
  readonly wsUrl: string
  readonly qrSvg: string
  readonly host: LanDiscoveredWorld & {
    readonly lanIp: string
    readonly port: number
  }
}

export type ParsedLanJoinTarget =
  | {
      readonly kind: "lan-url"
      readonly origin: string
      readonly inviteCode?: string | undefined
      readonly wsUrl?: string | undefined
      readonly worldId?: string | undefined
    }
  | {
      readonly kind: "invite-code"
      readonly code: string
    }

export interface ResolvedLanJoinTarget {
  readonly origin: string
  readonly worldId: string
  readonly worldName: string
  readonly hostName: string
  readonly inviteCode: string
  readonly lanUrl: string
  readonly wsUrl: string
  readonly seed: string
  readonly protocolVersion: number
}

export interface PromoteLanWorldToCloudInput {
  readonly snapshot?: WorldSnapshot | undefined
  readonly lanOrigin?: string | undefined
  readonly worldId?: string | undefined
  readonly cloudOrigin?: string | undefined
  readonly ownerActorId: string
  readonly ownerName: string
  readonly ownerPubKey?: string | undefined
  readonly timeoutMs?: number | undefined
}

export interface PromoteLanWorldToCloudResult {
  readonly worldId: string
  readonly inviteCode: string
  readonly inviteUrl: string
  readonly qrSvg: string
  readonly snapshot: WorldSnapshot
}

const stripTrailingSlash = (base: string): string => base.replace(/\/+$/, "")

let activeLanHttpBoundary: GameBuilderHttpBoundary = defaultGameBuilderHttpBoundary

export const setLanDiscoveryHttpBoundary = (boundary: GameBuilderHttpBoundary): void => {
  activeLanHttpBoundary = boundary
}

/**
 * Queries `/api/lan/worlds` (with fallback to `/api/lan/peers`) on the local
 * GameBuilder server or desktop companion to discover active LAN worlds on Wi-Fi.
 */
export const discoverLanWorlds = async (
  baseUrl = "",
  options: {
    readonly timeoutMs?: number | undefined
    readonly httpBoundary?: GameBuilderHttpBoundary | undefined
  } = {}
): Promise<ReadonlyArray<LanDiscoveredWorld>> => {
  const timeoutMs = options.timeoutMs ?? 2500
  const boundary = options.httpBoundary ?? activeLanHttpBoundary
  const prefix = stripTrailingSlash(baseUrl)

  const tryEndpoint = async (endpoint: string): Promise<ReadonlyArray<LanDiscoveredWorld> | null> => {
    try {
      const res = await boundary.fetch(`${prefix}${endpoint}`, {
        timeoutMs
      })
      if (!res.ok) return null
      const body = (await res.json()) as { worlds?: unknown; peers?: unknown }
      const rawList = Array.isArray(body.worlds)
        ? body.worlds
        : Array.isArray(body.peers)
          ? body.peers
          : []
      const decoded: Array<LanDiscoveredWorld> = []
      for (const item of rawList) {
        try {
          decoded.push(Schema.decodeUnknownSync(LanDiscoveredWorldSchema)(item))
        } catch {
          // skip malformed entries
        }
      }
      return decoded
    } catch {
      return null
    }
  }

  const fromWorlds = await tryEndpoint("/api/lan/worlds")
  if (fromWorlds !== null) return fromWorlds
  return (await tryEndpoint("/api/lan/peers")) ?? []
}

/**
 * Requests the local GameBuilder server / companion to host a world on the local LAN.
 */
export const startLocalLanHost = async (
  input: LanHostStartRequest,
  baseUrl = "",
  options: {
    readonly timeoutMs?: number | undefined
    readonly httpBoundary?: GameBuilderHttpBoundary | undefined
  } = {}
): Promise<LanHostStartResponse> => {
  const prefix = stripTrailingSlash(baseUrl)
  const boundary = options.httpBoundary ?? activeLanHttpBoundary
  const res = await boundary.fetch(`${prefix}/api/lan/host`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    timeoutMs: options.timeoutMs ?? 8000
  })
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string }
    throw new Error(errBody.error ?? `LAN host failed (HTTP ${res.status})`)
  }
  return (await res.json()) as LanHostStartResponse
}

/**
 * Stops a locally hosted LAN world managed by the local GameBuilder server.
 */
export const stopLocalLanHost = async (
  worldId: string,
  baseUrl = "",
  options: { readonly httpBoundary?: GameBuilderHttpBoundary | undefined } = {}
): Promise<void> => {
  const prefix = stripTrailingSlash(baseUrl)
  const boundary = options.httpBoundary ?? activeLanHttpBoundary
  await boundary
    .fetch(`${prefix}/api/lan/host`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stop: true, worldId }),
      timeoutMs: 4000
    })
    .catch(() => undefined)
}

/**
 * Parses a user-entered invite code, local IP:port, QR URL (`http://192.168.x.x:port/j/CODE`),
 * or direct WebSocket URL (`ws://192.168.x.x:port/ws/WORLD_ID`).
 */
export const parseLanJoinTarget = (raw: string): ParsedLanJoinTarget | null => {
  const trimmed = raw.trim()
  if (!trimmed) return null

  const hasScheme = /^(https?|wss?):\/\//i.test(trimmed)
  const looksLikeHostPort =
    !hasScheme &&
    (/^(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/.*)?$/.test(trimmed) ||
      /^localhost(:\d+)?(\/.*)?$/i.test(trimmed) ||
      /^[a-z0-9-]+\.local(:\d+)?(\/.*)?$/i.test(trimmed))

  if (hasScheme || looksLikeHostPort) {
    try {
      const normalized = hasScheme ? trimmed : `http://${trimmed}`
      const u = new URL(normalized)
      const isWs = u.protocol === "ws:" || u.protocol === "wss:"
      const httpProto = u.protocol === "https:" || u.protocol === "wss:" ? "https:" : "http:"
      const origin = `${httpProto}//${u.host}`
      const wsMatch = /^\/ws\/([^/]+)$/.exec(u.pathname)
      if (isWs && wsMatch) {
        return {
          kind: "lan-url",
          origin,
          wsUrl: u.toString(),
          worldId: decodeURIComponent(wsMatch[1]!)
        }
      }
      const inviteMatch = /^\/j\/([A-Za-z0-9_-]+)$/.exec(u.pathname)
      if (inviteMatch) {
        if (!hasScheme || isPrivateLanHost(u.hostname) || looksLikeHostPort) {
          return {
            kind: "lan-url",
            origin,
            inviteCode: inviteMatch[1]!
          }
        }
        return { kind: "invite-code", code: inviteMatch[1]! }
      }
      return { kind: "lan-url", origin }
    } catch {
      return null
    }
  }

  const embeddedInvite = /\/j\/([A-Za-z0-9_-]+)/.exec(trimmed)
  if (embeddedInvite) {
    return { kind: "invite-code", code: embeddedInvite[1]! }
  }
  if (/^[A-Za-z0-9_-]{3,24}$/.test(trimmed)) {
    return { kind: "invite-code", code: trimmed }
  }
  return null
}

/**
 * Resolves a LAN URL / manual IP:port into live LAN world connection metadata by
 * querying `/api/lan/info` (falling back to `/api/invites/:code`) on the target host.
 */
export const resolveLanJoinTarget = async (
  raw: string,
  options: {
    readonly timeoutMs?: number | undefined
    readonly httpBoundary?: GameBuilderHttpBoundary | undefined
  } = {}
): Promise<ResolvedLanJoinTarget | null> => {
  const parsed = parseLanJoinTarget(raw)
  if (!parsed || parsed.kind !== "lan-url") return null
  const timeoutMs = options.timeoutMs ?? 4000
  const boundary = options.httpBoundary ?? activeLanHttpBoundary

  try {
    const res = await boundary.fetch(`${parsed.origin}/api/lan/info`, {
      timeoutMs
    })
    if (res.ok) {
      const info = (await res.json()) as LanDiscoveredWorld
      if (info.worldId && info.wsUrl) {
        return {
          origin: parsed.origin,
          worldId: info.worldId,
          worldName: info.worldName,
          hostName: info.hostName,
          inviteCode: info.inviteCode,
          lanUrl: info.lanUrl,
          wsUrl: info.wsUrl,
          seed: info.seed,
          protocolVersion: info.protocolVersion ?? 1
        }
      }
    }
  } catch {
    // try invite fallback below
  }

  if (parsed.inviteCode) {
    try {
      const res = await boundary.fetch(
        `${parsed.origin}/api/invites/${encodeURIComponent(parsed.inviteCode)}`,
        { timeoutMs }
      )
      if (res.ok) {
        const data = (await res.json()) as {
          world?: { worldId: string; name: string; ownerName: string; seed: string; inviteCode: string }
          lanUrl?: string
          wsUrl?: string
        }
        if (data.world) {
          const wsProto = parsed.origin.startsWith("https:") ? "wss:" : "ws:"
          const host = parsed.origin.replace(/^https?:\/\//, "")
          return {
            origin: parsed.origin,
            worldId: data.world.worldId,
            worldName: data.world.name,
            hostName: data.world.ownerName,
            inviteCode: data.world.inviteCode,
            lanUrl: data.lanUrl ?? `${parsed.origin}/j/${data.world.inviteCode}`,
            wsUrl: data.wsUrl ?? `${wsProto}//${host}/ws/${encodeURIComponent(data.world.worldId)}`,
            seed: data.world.seed,
            protocolVersion: 1
          }
        }
      }
    } catch {
      return null
    }
  }

  if (parsed.wsUrl && parsed.worldId) {
    return {
      origin: parsed.origin,
      worldId: parsed.worldId,
      worldName: "LAN World",
      hostName: "LAN Host",
      inviteCode: "",
      lanUrl: parsed.origin,
      wsUrl: parsed.wsUrl,
      seed: "",
      protocolVersion: 1
    }
  }

  return null
}

/**
 * Seamlessly promotes a locally hosted LAN world snapshot to a cloud-hosted
 * GameBuilder server while preserving all pieces, chests, claims, members, and audit log.
 */
export const promoteLanWorldToCloud = async (
  input: PromoteLanWorldToCloudInput & {
    readonly httpBoundary?: GameBuilderHttpBoundary | undefined
  }
): Promise<PromoteLanWorldToCloudResult> => {
  const timeoutMs = input.timeoutMs ?? 8000
  const boundary = input.httpBoundary ?? activeLanHttpBoundary
  let snapshot = input.snapshot

  if (!snapshot) {
    if (!input.lanOrigin || !input.worldId) {
      throw new Error("Either snapshot or lanOrigin + worldId is required to promote a LAN world")
    }
    const lanPrefix = stripTrailingSlash(input.lanOrigin)
    const snapRes = await boundary.fetch(
      `${lanPrefix}/api/worlds/${encodeURIComponent(input.worldId)}`,
      { timeoutMs }
    )
    if (!snapRes.ok) {
      throw new Error(`Failed to fetch LAN world snapshot (HTTP ${snapRes.status})`)
    }
    const snapBody = (await snapRes.json()) as { snapshot?: unknown }
    snapshot = Schema.decodeUnknownSync(WorldSnapshotSchema)(snapBody.snapshot)
  }

  const cloudPrefix = stripTrailingSlash(input.cloudOrigin ?? "")
  const res = await boundary.fetch(`${cloudPrefix}/api/worlds`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      snapshot,
      ownerActorId: input.ownerActorId,
      ownerName: input.ownerName,
      ownerPubKey: input.ownerPubKey
    }),
    timeoutMs
  })
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string }
    throw new Error(errBody.error ?? `Cloud promotion failed (HTTP ${res.status})`)
  }

  const data = (await res.json()) as {
    worldId: string
    inviteCode: string
    inviteUrl: string
    snapshot: WorldSnapshot
  }
  const inviteUrl = data.inviteUrl || `${cloudPrefix}/j/${data.inviteCode}`
  return {
    worldId: data.worldId,
    inviteCode: data.inviteCode,
    inviteUrl,
    qrSvg: renderQrSvg(inviteUrl, 176),
    snapshot: Schema.decodeUnknownSync(WorldSnapshotSchema)(data.snapshot)
  }
}
