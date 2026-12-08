import { Schema } from "effect"
import {
  DEFAULT_CONTENT_PACK,
  WorldContentPackSchema,
  type AuditEntry,
  type ParentApprovalRequest,
  type ParentAuditEvent,
  type ParentPermissionGrant,
  type PieceKind,
  type WorldContentPack,
  type WorldSimState
} from "@openagentsinc/worlds"
import type { GuestDeviceIdentity, StoredLocalWorld } from "./storage.ts"
import type { RendererStatus } from "./renderer.ts"
import type { LanDiscoveredWorld, LanHostStartResponse } from "./lan-discovery.ts"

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

export const postDemoStreamChatApi = async (
  worldId: string,
  channel: string,
  sender: string,
  text: string
): Promise<{ ok: boolean; reason?: string | undefined } | null> => {
  try {
    const res = await fetch(`/api/worlds/${encodeURIComponent(worldId)}/stream-chat`, {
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
  const res = await fetch(`/api/worlds/${encodeURIComponent(worldId)}/twitch`, {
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
    const res = await fetch(`/api/parent/requests/${encodeURIComponent(requestId)}`, {
      signal: AbortSignal.timeout(6000)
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
  const res = await fetch("/api/parent/approve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requestId, decision })
  })
  if (!res.ok) return null
  const data = (await res.json()) as { request: ParentApprovalRequest }
  return data.request
}
