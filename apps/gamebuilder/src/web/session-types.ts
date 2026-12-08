import { Schema } from "effect"
import {
  defaultGameBuilderHttpBoundary,
  type GameBuilderHttpBoundary
} from "./http-client.ts"
import {
  DEFAULT_CONTENT_PACK,
  WorldContentPackSchema,
  type AuditEntry,
  type ParentApprovalRequest,
  type ParentAuditEvent,
  type ParentPermissionGrant,
  type PieceKind,
  type WorldContentPack,
  type WorldSimState,
  type WorldSnapshot
} from "@openagentsinc/worlds"
import type { GuestDeviceIdentity, StoredLocalWorld } from "./storage.ts"
import type { RendererStatus } from "./renderer.ts"
import type { LanDiscoveredWorld, LanHostStartResponse } from "./lan-discovery.ts"
import type { WorldBackupSummary } from "./backup-storage.ts"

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
  readonly lanWorlds: ReadonlyArray<LanDiscoveredWorld>
  readonly lanHost: LanHostStartResponse | null
  readonly isLanSession: boolean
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
  readonly parentReviewGrant: ParentPermissionGrant | null
  readonly parentReviewDone: string | null
  readonly familyGrants: ReadonlyArray<ParentPermissionGrant>
  readonly familyAudit: ReadonlyArray<ParentAuditEvent>
  readonly kickedReason: string | null
  readonly negotiatedProtocolVersion: number | null
  readonly serverProtocolVersion: number | null
  readonly negotiatedCapabilities: ReadonlyArray<string>
  readonly compatNotice: string | null
  readonly storagePersisted: boolean
  readonly worldBackups: ReadonlyArray<WorldBackupSummary>
}

export const BUILD_HOTBAR: ReadonlyArray<{ readonly kind: PieceKind; readonly label: string }> = [
  { kind: "hab_wall", label: "1 Hab Wall" },
  { kind: "solar_panel", label: "2 Solar" },
  { kind: "chest", label: "3 Chest" },
  { kind: "beacon", label: "4 Beacon" },
  { kind: "bridge", label: "5 Bridge" },
  { kind: "battery_pedestal", label: "6 Battery" }
]

export const randomId = (prefix: string): string => {
  const bytes = new Uint8Array(5)
  crypto.getRandomValues(bytes)
  return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`
}

let activeHttpBoundary: GameBuilderHttpBoundary = defaultGameBuilderHttpBoundary

export const setGameBuilderHttpBoundary = (boundary: GameBuilderHttpBoundary): void => {
  activeHttpBoundary = boundary
}

export const fetchRuntimeContentPack = async (): Promise<WorldContentPack> => {
  try {
    const res = await activeHttpBoundary.fetch("/api/content-pack", { timeoutMs: 2500 })
    if (!res.ok) return DEFAULT_CONTENT_PACK
    const data = (await res.json()) as { contentPack?: unknown }
    if (!data.contentPack) return DEFAULT_CONTENT_PACK
    return Schema.decodeUnknownSync(WorldContentPackSchema)(data.contentPack)
  } catch {
    return DEFAULT_CONTENT_PACK
  }
}

export const postDemoStreamChatApi = async (
  worldId: string,
  channel: string,
  sender: string,
  text: string
): Promise<{ ok: boolean; reason?: string | undefined } | null> => {
  try {
    const res = await activeHttpBoundary.fetch(`/api/worlds/${encodeURIComponent(worldId)}/stream-chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: "demo",
        channel,
        sender: sender.trim() || "MarsViewer",
        badge: "SUB",
        text
      })
    })
    const data = (await res.json()) as { ok?: boolean; reason?: string }
    return { ok: res.ok, reason: data.reason }
  } catch {
    return null
  }
}

export const postConnectTwitchApi = async (
  worldId: string,
  channel: string
): Promise<{ connected: boolean; channel: string | null } | null> => {
  const res = await activeHttpBoundary.fetch(`/api/worlds/${encodeURIComponent(worldId)}/twitch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ channel })
  })
  if (!res.ok) return null
  return (await res.json()) as { connected: boolean; channel: string | null }
}

export const fetchParentRequestApi = async (
  requestId: string
): Promise<{ ok: true; request: ParentApprovalRequest } | { ok: false; kind: "not_found" | "network" }> => {
  try {
    const res = await activeHttpBoundary.fetch(`/api/parent/requests/${encodeURIComponent(requestId)}`, {
      timeoutMs: 6000
    })
    if (!res.ok) return { ok: false, kind: "not_found" }
    const data = (await res.json()) as { request: ParentApprovalRequest }
    return { ok: true, request: data.request }
  } catch {
    return { ok: false, kind: "network" }
  }
}

export const postParentDecisionApi = async (
  requestId: string,
  decision: "approved" | "denied"
): Promise<ParentApprovalRequest | null> => {
  const res = await activeHttpBoundary.fetch("/api/parent/approve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requestId, decision })
  })
  if (!res.ok) return null
  const data = (await res.json()) as { request: ParentApprovalRequest }
  return data.request
}

export const postClassCodeActionApi = async (
  worldId: string,
  action: "rotate" | "end",
  actorId: string,
  actorName: string
): Promise<boolean> => {
  const res = await activeHttpBoundary.fetch(`/api/worlds/${encodeURIComponent(worldId)}/gate/class-code`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, actorId, actorName })
  })
  return res.ok
}

export const publishWorldApi = async (payload: {
  snapshot: WorldSnapshot
  ownerActorId: string
  ownerName: string
  ownerPubKey: string
}): Promise<{ worldId: string; inviteCode: string; inviteUrl: string; snapshot: WorldSnapshot }> => {
  const res = await activeHttpBoundary.fetch("/api/worlds", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    timeoutMs: 8000
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as {
    worldId: string
    inviteCode: string
    inviteUrl: string
    snapshot: WorldSnapshot
  }
}

export const fetchInviteApi = async (code: string): Promise<PendingInviteInfo | null> => {
  const res = await activeHttpBoundary.fetch(`/api/invites/${encodeURIComponent(code)}`, {
    timeoutMs: 6000
  })
  if (!res.ok) return null
  const data = (await res.json()) as { world: PendingInviteInfo }
  return data.world
}

export const postJoinWorldApi = async (
  worldId: string,
  body: Record<string, unknown>
): Promise<{
  status: number
  ok: boolean
  body: {
    error?: string
    seatTicket?: string
    requiresParentApproval?: boolean
    request?: ParentApprovalRequest
    parentApprovalUrl?: string
  }
}> => {
  const res = await activeHttpBoundary.fetch(`/api/worlds/${encodeURIComponent(worldId)}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    timeoutMs: 8000
  })
  const parsed = (await res.json()) as {
    error?: string
    seatTicket?: string
    requiresParentApproval?: boolean
    request?: ParentApprovalRequest
    parentApprovalUrl?: string
  }
  return { status: res.status, ok: res.ok, body: parsed }
}

export const fetchAuditApi = async (
  apiOrigin: string,
  worldId: string,
  targetId?: string
): Promise<ReadonlyArray<AuditEntry> | null> => {
  try {
    const qs = targetId ? `?targetId=${encodeURIComponent(targetId)}` : ""
    const res = await activeHttpBoundary.fetch(`${apiOrigin}/api/worlds/${encodeURIComponent(worldId)}/audit${qs}`, {
      timeoutMs: 4000
    })
    if (!res.ok) return null
    const data = (await res.json()) as { entries: ReadonlyArray<AuditEntry> }
    return data.entries
  } catch {
    return null
  }
}
