/**
 * Family permissions, pluggable parent notification delivery adapters
 * (push webhook, email API, SMS API, in-memory test/dev), standing grant &
 * parent audit persistence (`sw_parent_grants`, `sw_parent_audit`), instant
 * approval, and instant WebSocket revocation.
 */

import crypto from "node:crypto"
import { Config, ConfigProvider, Context, Duration, Effect, Layer, Option, Schedule, Schema } from "effect"
import type { Pool } from "pg"
import { NotificationDeliveryError } from "./effectErrors.ts"
import {
  DEFAULT_PARENT_REQUEST_TTL_MS,
  ParentPermissionScopeSchema,
  findActiveParentGrant,
  hasActiveParentGrant,
  isParentGrantActive,
  isParentRequestExpired,
  type NotificationChannel,
  type ParentApprovalRequest,
  type ParentAuditAction,
  type ParentAuditEvent,
  type ParentPermissionGrant,
  type ParentPermissionScope
} from "@openagentsinc/worlds"
import type { WorldsDb } from "./db.ts"

export interface ParentNotificationPayload {
  readonly requestId: string
  readonly childActorId: string
  readonly childName: string
  readonly worldId: string
  readonly worldName: string
  readonly hostActorId: string
  readonly hostName: string
  readonly inviteCode: string
  readonly approvalUrl: string
  readonly expiresAtMs: number
  readonly recipient: string
  readonly channel?: NotificationChannel | undefined
}

export interface ParentNotificationReceipt {
  readonly delivered: boolean
  readonly channel: NotificationChannel
  readonly recipient: string
  readonly sentAtMs: number
  readonly messageId?: string | undefined
  readonly error?: string | undefined
}

export interface ParentNotificationAdapter {
  readonly channel: NotificationChannel
  readonly name: string
  readonly send: (payload: ParentNotificationPayload) => Promise<ParentNotificationReceipt>
}

export interface RecordedNotification {
  readonly payload: ParentNotificationPayload
  readonly receipt: ParentNotificationReceipt
}

export class InMemoryNotificationAdapter implements ParentNotificationAdapter {
  readonly channel: NotificationChannel
  readonly name: string
  readonly deliveries: Array<RecordedNotification> = []
  private readonly fail: boolean

  constructor(options?: {
    readonly channel?: NotificationChannel | undefined
    readonly name?: string | undefined
    readonly fail?: boolean | undefined
  }) {
    this.channel = options?.channel ?? "magic_link"
    this.name = options?.name ?? `in-memory-${this.channel}`
    this.fail = options?.fail ?? false
  }

  async send(payload: ParentNotificationPayload): Promise<ParentNotificationReceipt> {
    const sentAtMs = Date.now()
    const receipt: ParentNotificationReceipt = this.fail
      ? {
          delivered: false,
          channel: this.channel,
          recipient: payload.recipient,
          sentAtMs,
          error: "Simulated delivery failure"
        }
      : {
          delivered: true,
          channel: this.channel,
          recipient: payload.recipient,
          sentAtMs,
          messageId: `msg_${crypto.randomBytes(6).toString("hex")}`
        }
    this.deliveries.push({ payload, receipt })
    return receipt
  }
}

export class WebhookPushAdapter implements ParentNotificationAdapter {
  readonly channel: NotificationChannel = "push"
  readonly name = "webhook-push"
  private readonly webhookUrl: string
  private readonly authToken: string | undefined
  private readonly fetchImpl: typeof fetch

  constructor(options: {
    readonly webhookUrl: string
    readonly authToken?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  }) {
    this.webhookUrl = options.webhookUrl
    this.authToken = options.authToken
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  async send(payload: ParentNotificationPayload): Promise<ParentNotificationReceipt> {
    const sentAtMs = Date.now()
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" }
      if (this.authToken) headers.Authorization = `Bearer ${this.authToken}`
      const res = await this.fetchImpl(this.webhookUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          type: "parent_approval_request",
          ...payload
        }),
        signal: AbortSignal.timeout(8000)
      })
      return {
        delivered: res.ok,
        channel: this.channel,
        recipient: payload.recipient,
        sentAtMs,
        ...(res.ok
          ? { messageId: res.headers.get("x-message-id") ?? `push_${payload.requestId}` }
          : { error: `HTTP ${res.status}` })
      }
    } catch (err) {
      return {
        delivered: false,
        channel: this.channel,
        recipient: payload.recipient,
        sentAtMs,
        error: err instanceof Error ? err.message : "Push delivery failed"
      }
    }
  }
}

export class EmailApiAdapter implements ParentNotificationAdapter {
  readonly channel: NotificationChannel = "email"
  readonly name = "email-api"
  private readonly apiUrl: string
  private readonly apiKey: string | undefined
  private readonly fromAddress: string
  private readonly fetchImpl: typeof fetch

  constructor(options: {
    readonly apiUrl: string
    readonly apiKey?: string | undefined
    readonly fromAddress?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  }) {
    this.apiUrl = options.apiUrl
    this.apiKey = options.apiKey
    this.fromAddress = options.fromAddress ?? "family@openagents.com"
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  async send(payload: ParentNotificationPayload): Promise<ParentNotificationReceipt> {
    const sentAtMs = Date.now()
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" }
      if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`
      const subject = `${payload.childName} asked to join ${payload.worldName}`
      const text = `${payload.childName} asked to join ${payload.worldName} (hosted by ${payload.hostName}). Review and approve: ${payload.approvalUrl}`
      const res = await this.fetchImpl(this.apiUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          from: this.fromAddress,
          to: payload.recipient,
          subject,
          text,
          approvalUrl: payload.approvalUrl,
          requestId: payload.requestId
        }),
        signal: AbortSignal.timeout(8000)
      })
      return {
        delivered: res.ok,
        channel: this.channel,
        recipient: payload.recipient,
        sentAtMs,
        ...(res.ok
          ? { messageId: res.headers.get("x-message-id") ?? `email_${payload.requestId}` }
          : { error: `HTTP ${res.status}` })
      }
    } catch (err) {
      return {
        delivered: false,
        channel: this.channel,
        recipient: payload.recipient,
        sentAtMs,
        error: err instanceof Error ? err.message : "Email delivery failed"
      }
    }
  }
}

export class SmsApiAdapter implements ParentNotificationAdapter {
  readonly channel: NotificationChannel = "sms"
  readonly name = "sms-api"
  private readonly apiUrl: string
  private readonly apiKey: string | undefined
  private readonly fromNumber: string | undefined
  private readonly fetchImpl: typeof fetch

  constructor(options: {
    readonly apiUrl: string
    readonly apiKey?: string | undefined
    readonly fromNumber?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  }) {
    this.apiUrl = options.apiUrl
    this.apiKey = options.apiKey
    this.fromNumber = options.fromNumber
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  async send(payload: ParentNotificationPayload): Promise<ParentNotificationReceipt> {
    const sentAtMs = Date.now()
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" }
      if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`
      const body = `${payload.childName} wants to join ${payload.worldName}. Approve: ${payload.approvalUrl}`
      const res = await this.fetchImpl(this.apiUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...(this.fromNumber ? { from: this.fromNumber } : {}),
          to: payload.recipient,
          body,
          approvalUrl: payload.approvalUrl,
          requestId: payload.requestId
        }),
        signal: AbortSignal.timeout(8000)
      })
      return {
        delivered: res.ok,
        channel: this.channel,
        recipient: payload.recipient,
        sentAtMs,
        ...(res.ok
          ? { messageId: res.headers.get("x-message-id") ?? `sms_${payload.requestId}` }
          : { error: `HTTP ${res.status}` })
      }
    } catch (err) {
      return {
        delivered: false,
        channel: this.channel,
        recipient: payload.recipient,
        sentAtMs,
        error: err instanceof Error ? err.message : "SMS delivery failed"
      }
    }
  }
}

export const createNotificationAdaptersFromEnv = (
  env: NodeJS.ProcessEnv = process.env
): ReadonlyArray<ParentNotificationAdapter> => {
  const adapters: Array<ParentNotificationAdapter> = []
  if (env.PARENT_PUSH_WEBHOOK_URL?.trim()) {
    adapters.push(
      new WebhookPushAdapter({
        webhookUrl: env.PARENT_PUSH_WEBHOOK_URL.trim(),
        authToken: env.PARENT_PUSH_WEBHOOK_TOKEN?.trim() || undefined
      })
    )
  }
  if (env.PARENT_EMAIL_API_URL?.trim()) {
    adapters.push(
      new EmailApiAdapter({
        apiUrl: env.PARENT_EMAIL_API_URL.trim(),
        apiKey: env.PARENT_EMAIL_API_KEY?.trim() || undefined,
        fromAddress: env.PARENT_EMAIL_FROM?.trim() || undefined
      })
    )
  }
  if (env.PARENT_SMS_API_URL?.trim()) {
    adapters.push(
      new SmsApiAdapter({
        apiUrl: env.PARENT_SMS_API_URL.trim(),
        apiKey: env.PARENT_SMS_API_KEY?.trim() || undefined,
        fromNumber: env.PARENT_SMS_FROM?.trim() || undefined
      })
    )
  }
  if (adapters.length === 0) {
    adapters.push(new InMemoryNotificationAdapter({ channel: "magic_link" }))
  }
  return adapters
}

export const PARENT_PERMISSIONS_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS sw_parent_grants (
  grant_id TEXT PRIMARY KEY,
  parent_contact TEXT NOT NULL,
  child_actor_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  world_id TEXT,
  host_actor_id TEXT,
  granted_at_ms BIGINT NOT NULL,
  expires_at_ms BIGINT,
  revoked_at_ms BIGINT
);
CREATE INDEX IF NOT EXISTS idx_sw_parent_grants_child ON sw_parent_grants (child_actor_id, revoked_at_ms);

CREATE TABLE IF NOT EXISTS sw_parent_audit (
  event_id TEXT PRIMARY KEY,
  child_actor_id TEXT NOT NULL,
  child_name TEXT NOT NULL,
  world_id TEXT NOT NULL,
  world_name TEXT NOT NULL,
  host_actor_id TEXT NOT NULL,
  host_name TEXT NOT NULL,
  action TEXT NOT NULL,
  wall_time_ms BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sw_parent_audit_child ON sw_parent_audit (child_actor_id, wall_time_ms DESC);
`

export interface ParentPermissionsStore {
  readonly init: () => Promise<void>
  readonly saveGrant: (grant: ParentPermissionGrant) => Promise<void>
  readonly getGrant: (grantId: string) => Promise<ParentPermissionGrant | null>
  readonly listGrants: (opts?: {
    readonly childActorId?: string | undefined
    readonly includeRevoked?: boolean | undefined
  }) => Promise<ReadonlyArray<ParentPermissionGrant>>
  readonly revokeGrant: (grantId: string, revokedAtMs: number) => Promise<ParentPermissionGrant | null>
  readonly appendAudit: (event: ParentAuditEvent) => Promise<void>
  readonly queryAudit: (opts?: {
    readonly childActorId?: string | undefined
    readonly limit?: number | undefined
  }) => Promise<ReadonlyArray<ParentAuditEvent>>
  readonly hasChildHistory: (childActorId: string) => Promise<boolean>
}

export const createPostgresParentPermissionsStore = (pool: Pool): ParentPermissionsStore => {
  const mapGrantRow = (r: {
    grant_id: string
    parent_contact: string
    child_actor_id: string
    scope: ParentPermissionScope
    world_id: string | null
    host_actor_id: string | null
    granted_at_ms: string
    expires_at_ms: string | null
    revoked_at_ms: string | null
  }): ParentPermissionGrant => ({
    grantId: r.grant_id,
    parentContact: r.parent_contact,
    childActorId: r.child_actor_id,
    scope: r.scope,
    ...(r.world_id ? { worldId: r.world_id } : {}),
    ...(r.host_actor_id ? { hostActorId: r.host_actor_id } : {}),
    grantedAtMs: Number(r.granted_at_ms),
    ...(r.expires_at_ms ? { expiresAtMs: Number(r.expires_at_ms) } : {}),
    ...(r.revoked_at_ms ? { revokedAtMs: Number(r.revoked_at_ms) } : {})
  })

  return {
    init: async () => {
      await pool.query(PARENT_PERMISSIONS_MIGRATION_SQL)
    },
    saveGrant: async (grant) => {
      await pool.query(
        `INSERT INTO sw_parent_grants (
           grant_id, parent_contact, child_actor_id, scope,
           world_id, host_actor_id, granted_at_ms, expires_at_ms, revoked_at_ms
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (grant_id) DO UPDATE SET
           expires_at_ms = EXCLUDED.expires_at_ms,
           revoked_at_ms = EXCLUDED.revoked_at_ms`,
        [
          grant.grantId,
          grant.parentContact,
          grant.childActorId,
          grant.scope,
          grant.worldId ?? null,
          grant.hostActorId ?? null,
          grant.grantedAtMs,
          grant.expiresAtMs ?? null,
          grant.revokedAtMs ?? null
        ]
      )
    },
    getGrant: async (grantId) => {
      const res = await pool.query("SELECT * FROM sw_parent_grants WHERE grant_id = $1", [grantId])
      const r = res.rows[0]
      return r ? mapGrantRow(r) : null
    },
    listGrants: async (opts) => {
      const params: Array<unknown> = []
      const where: Array<string> = []
      if (opts?.childActorId) {
        params.push(opts.childActorId)
        where.push(`child_actor_id = $${params.length}`)
      }
      if (!opts?.includeRevoked) {
        where.push("revoked_at_ms IS NULL")
      }
      const sql = `SELECT * FROM sw_parent_grants${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY granted_at_ms DESC`
      const res = await pool.query(sql, params)
      return res.rows.map(mapGrantRow)
    },
    revokeGrant: async (grantId, revokedAtMs) => {
      const res = await pool.query(
        `UPDATE sw_parent_grants
         SET revoked_at_ms = COALESCE(revoked_at_ms, $2)
         WHERE grant_id = $1
         RETURNING *`,
        [grantId, revokedAtMs]
      )
      const r = res.rows[0]
      return r ? mapGrantRow(r) : null
    },
    appendAudit: async (event) => {
      await pool.query(
        `INSERT INTO sw_parent_audit (
           event_id, child_actor_id, child_name, world_id, world_name,
           host_actor_id, host_name, action, wall_time_ms
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (event_id) DO NOTHING`,
        [
          event.eventId,
          event.childActorId,
          event.childName,
          event.worldId,
          event.worldName,
          event.hostActorId,
          event.hostName,
          event.action,
          event.wallTimeMs
        ]
      )
    },
    queryAudit: async (opts) => {
      const params: Array<unknown> = []
      const where: Array<string> = []
      if (opts?.childActorId) {
        params.push(opts.childActorId)
        where.push(`child_actor_id = $${params.length}`)
      }
      const limit = Math.max(1, Math.min(200, opts?.limit ?? 50))
      params.push(limit)
      const res = await pool.query<{
        event_id: string
        child_actor_id: string
        child_name: string
        world_id: string
        world_name: string
        host_actor_id: string
        host_name: string
        action: ParentAuditAction
        wall_time_ms: string
      }>(
        `SELECT * FROM sw_parent_audit${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
         ORDER BY wall_time_ms DESC LIMIT $${params.length}`,
        params
      )
      return res.rows.map((r) => ({
        eventId: r.event_id,
        childActorId: r.child_actor_id,
        childName: r.child_name,
        worldId: r.world_id,
        worldName: r.world_name,
        hostActorId: r.host_actor_id,
        hostName: r.host_name,
        action: r.action,
        wallTimeMs: Number(r.wall_time_ms)
      }))
    },
    hasChildHistory: async (childActorId) => {
      const res = await pool.query(
        `SELECT 1 FROM sw_parent_grants WHERE child_actor_id = $1
         UNION ALL
         SELECT 1 FROM sw_parent_audit WHERE child_actor_id = $1
         LIMIT 1`,
        [childActorId]
      )
      return (res.rowCount ?? 0) > 0
    }
  }
}

export const createMemoryParentPermissionsStore = (): ParentPermissionsStore => {
  const grants = new Map<string, ParentPermissionGrant>()
  const audit: Array<ParentAuditEvent> = []

  return {
    init: async () => undefined,
    saveGrant: async (grant) => {
      grants.set(grant.grantId, { ...grant })
    },
    getGrant: async (grantId) => {
      const rec = grants.get(grantId)
      return rec ? { ...rec } : null
    },
    listGrants: async (opts) =>
      Array.from(grants.values())
        .filter((g) => {
          if (opts?.childActorId && g.childActorId !== opts.childActorId) return false
          if (!opts?.includeRevoked && g.revokedAtMs !== undefined) return false
          return true
        })
        .sort((a, b) => b.grantedAtMs - a.grantedAtMs)
        .map((g) => ({ ...g })),
    revokeGrant: async (grantId, revokedAtMs) => {
      const rec = grants.get(grantId)
      if (!rec) return null
      const updated: ParentPermissionGrant = {
        ...rec,
        revokedAtMs: rec.revokedAtMs ?? revokedAtMs
      }
      grants.set(grantId, updated)
      return { ...updated }
    },
    appendAudit: async (event) => {
      audit.push({ ...event })
    },
    queryAudit: async (opts) => {
      const limit = Math.max(1, Math.min(200, opts?.limit ?? 50))
      return audit
        .filter((e) => (!opts?.childActorId ? true : e.childActorId === opts.childActorId))
        .slice(-limit)
        .reverse()
        .map((e) => ({ ...e }))
    },
    hasChildHistory: async (childActorId) => {
      for (const g of grants.values()) {
        if (g.childActorId === childActorId) return true
      }
      return audit.some((e) => e.childActorId === childActorId)
    }
  }
}

export const createParentPermissionsStore = (db: WorldsDb): ParentPermissionsStore =>
  db.pool ? createPostgresParentPermissionsStore(db.pool) : createMemoryParentPermissionsStore()

export interface ActiveWorldSessionInfo {
  readonly worldId: string
  readonly worldName: string
  readonly hostActorId: string
  readonly hostName: string
}

export interface KickedChildWorldInfo extends ActiveWorldSessionInfo {
  readonly displayName: string
}

export interface ParentPermissionsServiceOptions {
  readonly db: WorldsDb
  readonly store?: ParentPermissionsStore | undefined
  readonly adapters?: ReadonlyArray<ParentNotificationAdapter> | undefined
  readonly requestTtlMs?: number | undefined
  readonly now?: (() => number) | undefined
  readonly emitSse: (channelKey: string, eventName: string, payload: unknown) => void
  readonly kickActorFromWorlds: (
    actorId: string,
    shouldKick: (info: ActiveWorldSessionInfo) => boolean,
    reason: string
  ) => ReadonlyArray<KickedChildWorldInfo>
  readonly resolveWorldInfo: (worldId: string) => Promise<ActiveWorldSessionInfo | null>
}

const inferChannelFromContact = (contact: string): NotificationChannel | undefined => {
  const trimmed = contact.trim()
  if (!trimmed) return undefined
  if (trimmed.includes("@")) return "email"
  if (/^\+?[0-9][0-9\s\-()]{6,18}$/.test(trimmed)) return "sms"
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://") || trimmed.startsWith("push:")) {
    return "push"
  }
  return undefined
}

export class ParentPermissionsService {
  readonly db: WorldsDb
  readonly store: ParentPermissionsStore
  readonly adapters: ReadonlyArray<ParentNotificationAdapter>
  readonly requestTtlMs: number
  private readonly now: () => number
  private readonly emitSse: ParentPermissionsServiceOptions["emitSse"]
  private readonly kickActorFromWorlds: ParentPermissionsServiceOptions["kickActorFromWorlds"]
  private readonly resolveWorldInfo: ParentPermissionsServiceOptions["resolveWorldInfo"]
  private readonly recentJoinAuditAt = new Map<string, number>()

  constructor(options: ParentPermissionsServiceOptions) {
    this.db = options.db
    this.store = options.store ?? createParentPermissionsStore(options.db)
    this.adapters = options.adapters ?? createNotificationAdaptersFromEnv()
    this.requestTtlMs = options.requestTtlMs ?? DEFAULT_PARENT_REQUEST_TTL_MS
    this.now = options.now ?? (() => Date.now())
    this.emitSse = options.emitSse
    this.kickActorFromWorlds = options.kickActorFromWorlds
    this.resolveWorldInfo = options.resolveWorldInfo
  }

  async init(): Promise<void> {
    await this.store.init()
  }

  private async recordAudit(input: {
    readonly childActorId: string
    readonly childName: string
    readonly worldId: string
    readonly worldName: string
    readonly hostActorId: string
    readonly hostName: string
    readonly action: ParentAuditAction
  }): Promise<ParentAuditEvent> {
    const event: ParentAuditEvent = {
      eventId: `pa_${crypto.randomBytes(6).toString("hex")}`,
      ...input,
      wallTimeMs: this.now()
    }
    await this.store.appendAudit(event)
    return event
  }

  private async dispatchNotifications(
    payload: ParentNotificationPayload
  ): Promise<ReadonlyArray<ParentNotificationReceipt>> {
    const preferred = payload.channel ?? inferChannelFromContact(payload.recipient)
    const matched = preferred
      ? this.adapters.filter((a) => a.channel === preferred)
      : []
    const targets = matched.length > 0 ? matched : this.adapters
    if (targets.length === 0) {
      return [
        {
          delivered: true,
          channel: "magic_link",
          recipient: payload.recipient,
          sentAtMs: this.now()
        }
      ]
    }
    return Promise.all(targets.map((adapter) => adapter.send(payload)))
  }

  async authorizeOrRequestChildJoin(input: {
    readonly worldId: string
    readonly worldName: string
    readonly inviteCode: string
    readonly hostActorId: string
    readonly hostName: string
    readonly childActorId: string
    readonly childName: string
    readonly parentContact?: string | undefined
    readonly notificationChannel?: NotificationChannel | undefined
    readonly origin: string
  }): Promise<
    | { readonly allowed: true; readonly grant: ParentPermissionGrant }
    | {
        readonly allowed: false
        readonly request: ParentApprovalRequest
        readonly parentApprovalUrl: string
        readonly notifications: ReadonlyArray<ParentNotificationReceipt>
      }
  > {
    const nowMs = this.now()
    const grants = await this.store.listGrants({
      childActorId: input.childActorId,
      includeRevoked: false
    })
    const activeGrant = findActiveParentGrant(grants, {
      childActorId: input.childActorId,
      worldId: input.worldId,
      hostActorId: input.hostActorId,
      nowMs
    })

    if (activeGrant) {
      const dedupKey = `${input.childActorId}:${input.worldId}`
      this.recentJoinAuditAt.set(dedupKey, nowMs)
      await this.recordAudit({
        childActorId: input.childActorId,
        childName: input.childName,
        worldId: input.worldId,
        worldName: input.worldName,
        hostActorId: input.hostActorId,
        hostName: input.hostName,
        action: "joined"
      })
      return { allowed: true, grant: activeGrant }
    }

    const parentContact =
      input.parentContact?.trim() ||
      process.env.PARENT_DEFAULT_CONTACT?.trim() ||
      "parent-magic-link"
    const expiresAtMs = nowMs + this.requestTtlMs
    const req: ParentApprovalRequest = {
      requestId: `par_${crypto.randomBytes(6).toString("hex")}`,
      worldId: input.worldId,
      worldName: input.worldName,
      inviteCode: input.inviteCode,
      childActorId: input.childActorId,
      childName: input.childName,
      status: "pending",
      createdAtMs: nowMs,
      hostActorId: input.hostActorId,
      hostName: input.hostName,
      parentContact,
      expiresAtMs
    }
    await this.db.createParentApproval(req)
    await this.recordAudit({
      childActorId: input.childActorId,
      childName: input.childName,
      worldId: input.worldId,
      worldName: input.worldName,
      hostActorId: input.hostActorId,
      hostName: input.hostName,
      action: "requested"
    })

    const parentApprovalUrl = `${input.origin}/parent/${req.requestId}`
    const notifications = await this.dispatchNotifications({
      requestId: req.requestId,
      childActorId: req.childActorId,
      childName: req.childName,
      worldId: req.worldId,
      worldName: req.worldName,
      hostActorId: input.hostActorId,
      hostName: input.hostName,
      inviteCode: req.inviteCode,
      approvalUrl: parentApprovalUrl,
      expiresAtMs,
      recipient: parentContact,
      channel: input.notificationChannel
    })
    this.emitSse(`actor:${req.childActorId}`, "parent_request", {
      request: req,
      parentApprovalUrl,
      notifications
    })

    return {
      allowed: false,
      request: req,
      parentApprovalUrl,
      notifications
    }
  }

  async getApprovalRequest(requestId: string): Promise<
    | { readonly ok: true; readonly status: 200; readonly request: ParentApprovalRequest }
    | {
        readonly ok: false
        readonly status: 404 | 410
        readonly error: string
        readonly code?: string | undefined
        readonly request?: ParentApprovalRequest | undefined
      }
  > {
    const req = await this.db.getParentApproval(requestId)
    if (!req) {
      return { ok: false, status: 404, error: "Approval request not found." }
    }
    if (req.status === "pending" && isParentRequestExpired(req, this.now(), this.requestTtlMs)) {
      return {
        ok: false,
        status: 410,
        code: "REQUEST_EXPIRED",
        error: "Approval request has expired.",
        request: req
      }
    }
    return { ok: true, status: 200, request: req }
  }

  async resolveApprovalRequest(input: {
    readonly requestId: string
    readonly decision: "approved" | "denied"
    readonly scope?: unknown
    readonly expiresInMs?: unknown
    readonly parentContact?: string | undefined
  }): Promise<
    | {
        readonly ok: true
        readonly status: 200
        readonly request: ParentApprovalRequest
        readonly grant?: ParentPermissionGrant | undefined
      }
    | {
        readonly ok: false
        readonly status: 400 | 404 | 409 | 410
        readonly error: string
        readonly code?: string | undefined
        readonly request?: ParentApprovalRequest | undefined
      }
  > {
    let scope: ParentPermissionScope = "one_time_world"
    if (input.scope !== undefined) {
      try {
        scope = Schema.decodeUnknownSync(ParentPermissionScopeSchema)(input.scope)
      } catch {
        return {
          ok: false,
          status: 400,
          code: "INVALID_SCOPE",
          error: "Invalid permission scope."
        }
      }
    }

    const req = await this.db.getParentApproval(input.requestId)
    if (!req) {
      return { ok: false, status: 404, error: "Approval request not found." }
    }
    const nowMs = this.now()
    if (req.status === "pending" && isParentRequestExpired(req, nowMs, this.requestTtlMs)) {
      return {
        ok: false,
        status: 410,
        code: "REQUEST_EXPIRED",
        error: "Approval request has expired.",
        request: req
      }
    }
    if (req.status !== "pending") {
      return {
        ok: false,
        status: 409,
        code: "REQUEST_RESOLVED",
        error: "Approval request was already resolved.",
        request: req
      }
    }

    const worldInfo =
      req.hostActorId && req.hostName
        ? {
            worldId: req.worldId,
            worldName: req.worldName,
            hostActorId: req.hostActorId,
            hostName: req.hostName
          }
        : await this.resolveWorldInfo(req.worldId)
    const hostActorId = worldInfo?.hostActorId ?? req.hostActorId ?? ""
    const hostName = worldInfo?.hostName ?? req.hostName ?? "Host"

    if (input.decision === "denied") {
      const resolved = await this.db.resolveParentApproval(req.requestId, "denied", nowMs)
      if (!resolved) {
        return { ok: false, status: 404, error: "Approval request not found." }
      }
      await this.recordAudit({
        childActorId: req.childActorId,
        childName: req.childName,
        worldId: req.worldId,
        worldName: req.worldName,
        hostActorId,
        hostName,
        action: "denied"
      })
      this.emitSse(`actor:${resolved.childActorId}`, "parent_approval", resolved)
      this.emitSse(`request:${resolved.requestId}`, "parent_approval", resolved)
      return { ok: true, status: 200, request: resolved }
    }

    const expiresInMs =
      typeof input.expiresInMs === "number" && Number.isFinite(input.expiresInMs) && input.expiresInMs > 0
        ? input.expiresInMs
        : undefined
    const grant: ParentPermissionGrant = {
      grantId: `pg_${crypto.randomBytes(6).toString("hex")}`,
      parentContact: input.parentContact?.trim() || req.parentContact || "parent",
      childActorId: req.childActorId,
      scope,
      ...(scope !== "standing_host" ? { worldId: req.worldId } : {}),
      ...(hostActorId ? { hostActorId } : {}),
      grantedAtMs: nowMs,
      ...(expiresInMs !== undefined ? { expiresAtMs: nowMs + expiresInMs } : {})
    }
    await this.store.saveGrant(grant)
    const resolved = await this.db.resolveParentApproval(req.requestId, "approved", nowMs, {
      scope,
      grantId: grant.grantId
    })
    if (!resolved) {
      return { ok: false, status: 404, error: "Approval request not found." }
    }
    await this.recordAudit({
      childActorId: req.childActorId,
      childName: req.childName,
      worldId: req.worldId,
      worldName: req.worldName,
      hostActorId,
      hostName,
      action: "approved"
    })
    const ssePayload = { ...resolved, grant }
    this.emitSse(`actor:${resolved.childActorId}`, "parent_approval", ssePayload)
    this.emitSse(`request:${resolved.requestId}`, "parent_approval", ssePayload)
    return { ok: true, status: 200, request: resolved, grant }
  }

  async revokeGrants(input: {
    readonly grantId?: string | undefined
    readonly childActorId?: string | undefined
    readonly worldId?: string | undefined
    readonly hostActorId?: string | undefined
    readonly reason?: string | undefined
  }): Promise<
    | {
        readonly ok: true
        readonly status: 200
        readonly revokedGrants: ReadonlyArray<ParentPermissionGrant>
        readonly kickedCount: number
        readonly kickedWorlds: ReadonlyArray<string>
      }
    | { readonly ok: false; readonly status: 400 | 404; readonly error: string }
  > {
    const nowMs = this.now()
    const targets: Array<ParentPermissionGrant> = []

    if (input.grantId) {
      const existing = await this.store.getGrant(input.grantId)
      if (!existing) {
        return { ok: false, status: 404, error: "Permission grant not found." }
      }
      targets.push(existing)
    } else if (input.childActorId) {
      const active = await this.store.listGrants({
        childActorId: input.childActorId,
        includeRevoked: false
      })
      for (const grant of active) {
        if (input.worldId && grant.worldId !== input.worldId) continue
        if (input.hostActorId && grant.hostActorId !== input.hostActorId) continue
        targets.push(grant)
      }
    } else {
      return { ok: false, status: 400, error: "grantId or childActorId is required." }
    }

    const revokedGrants: Array<ParentPermissionGrant> = []
    const affectedChildren = new Set<string>()
    for (const grant of targets) {
      const updated = await this.store.revokeGrant(grant.grantId, nowMs)
      if (updated) {
        revokedGrants.push(updated)
        affectedChildren.add(updated.childActorId)
      }
    }

    const reason = input.reason?.trim() || "Parent revoked access to this world."
    const kickedWorldsSet = new Set<string>()
    let kickedCount = 0
    const kickedMetaByChild = new Map<string, ReadonlyArray<KickedChildWorldInfo>>()

    for (const childActorId of affectedChildren) {
      const remaining = await this.store.listGrants({
        childActorId,
        includeRevoked: false
      })
      const kicked = this.kickActorFromWorlds(
        childActorId,
        (session) =>
          !hasActiveParentGrant(remaining, {
            childActorId,
            worldId: session.worldId,
            hostActorId: session.hostActorId,
            nowMs
          }),
        reason
      )
      kickedMetaByChild.set(childActorId, kicked)
      kickedCount += kicked.length
      for (const info of kicked) kickedWorldsSet.add(info.worldId)
    }

    for (const grant of revokedGrants) {
      const kicked = kickedMetaByChild.get(grant.childActorId) ?? []
      const firstKicked = kicked[0]
      const worldInfo =
        firstKicked ??
        (grant.worldId ? await this.resolveWorldInfo(grant.worldId) : null)
      const prevAudit = await this.store.queryAudit({ childActorId: grant.childActorId, limit: 1 })
      const childName = firstKicked?.displayName ?? prevAudit[0]?.childName ?? grant.childActorId

      await this.recordAudit({
        childActorId: grant.childActorId,
        childName,
        worldId: worldInfo?.worldId ?? grant.worldId ?? "*",
        worldName: worldInfo?.worldName ?? (grant.scope === "standing_host" ? "Host worlds" : "World"),
        hostActorId: worldInfo?.hostActorId ?? grant.hostActorId ?? "",
        hostName: worldInfo?.hostName ?? prevAudit[0]?.hostName ?? "Host",
        action: "revoked"
      })

      this.emitSse(`actor:${grant.childActorId}`, "parent_revocation", {
        grantId: grant.grantId,
        childActorId: grant.childActorId,
        scope: grant.scope,
        worldId: grant.worldId,
        hostActorId: grant.hostActorId,
        revokedAtMs: grant.revokedAtMs ?? nowMs,
        kickedWorlds: kicked.map((k) => k.worldId)
      })
    }

    return {
      ok: true,
      status: 200,
      revokedGrants,
      kickedCount,
      kickedWorlds: Array.from(kickedWorldsSet)
    }
  }

  async checkWebSocketAccess(input: {
    readonly worldId: string
    readonly worldName: string
    readonly hostActorId: string
    readonly hostName: string
    readonly actorId: string
    readonly displayName: string
    readonly isAdmin: boolean
  }): Promise<{ readonly allowed: boolean; readonly reason?: string | undefined }> {
    if (input.isAdmin) return { allowed: true }
    const trackedChild = await this.store.hasChildHistory(input.actorId)
    if (!trackedChild) return { allowed: true }

    const nowMs = this.now()
    const grants = await this.store.listGrants({
      childActorId: input.actorId,
      includeRevoked: false
    })
    const active = findActiveParentGrant(grants, {
      childActorId: input.actorId,
      worldId: input.worldId,
      hostActorId: input.hostActorId,
      nowMs
    })
    if (!active) {
      return { allowed: false, reason: "Parent permission revoked or required." }
    }

    const dedupKey = `${input.actorId}:${input.worldId}`
    const lastJoin = this.recentJoinAuditAt.get(dedupKey)
    if (lastJoin === undefined || nowMs - lastJoin > 1000) {
      this.recentJoinAuditAt.set(dedupKey, nowMs)
      await this.recordAudit({
        childActorId: input.actorId,
        childName: input.displayName,
        worldId: input.worldId,
        worldName: input.worldName,
        hostActorId: input.hostActorId,
        hostName: input.hostName,
        action: "joined"
      })
    }
    return { allowed: true }
  }

  async queryAuditAndGrants(opts?: {
    readonly childActorId?: string | undefined
    readonly limit?: number | undefined
    readonly includeRevoked?: boolean | undefined
  }): Promise<{
    readonly events: ReadonlyArray<ParentAuditEvent>
    readonly grants: ReadonlyArray<ParentPermissionGrant>
  }> {
    const nowMs = this.now()
    const [events, allGrants] = await Promise.all([
      this.store.queryAudit({ childActorId: opts?.childActorId, limit: opts?.limit }),
      this.store.listGrants({
        childActorId: opts?.childActorId,
        includeRevoked: opts?.includeRevoked ?? true
      })
    ])
    const grants = opts?.includeRevoked
      ? allGrants
      : allGrants.filter((g) => isParentGrantActive(g, nowMs))
    return { events, grants }
  }
}

export class ParentNotificationAdapterService extends Context.Service<
  ParentNotificationAdapterService,
  ReadonlyArray<ParentNotificationAdapter>
>()("@openagentsinc/gamebuilder/ParentNotificationAdapterService") {}

const retryTransientNotification = <A>(
  channel: string,
  recipient: string,
  sendOnce: () => Promise<A>,
  retries = 2
): Effect.Effect<A, NotificationDeliveryError> =>
  Effect.tryPromise({
    try: sendOnce,
    catch: (err) =>
      new NotificationDeliveryError({
        channel,
        recipient,
        message: err instanceof Error ? err.message : String(err)
      })
  }).pipe(
    Effect.retry({
      schedule: Schedule.exponential(Duration.millis(50), 2),
      times: retries
    })
  )

const wrapAdapterWithRetry = (
  adapter: ParentNotificationAdapter,
  retries = 2
): ParentNotificationAdapter => ({
  channel: adapter.channel,
  name: adapter.name,
  send: (payload) =>
    Effect.runPromise(
      retryTransientNotification(
        adapter.channel,
        payload.recipient,
        async () => {
          const receipt = await adapter.send(payload)
          if (!receipt.delivered && receipt.error && /5\d\d|network|timeout/i.test(receipt.error)) {
            throw new Error(receipt.error)
          }
          return receipt
        },
        retries
      ).pipe(
        Effect.catch((err) =>
          Effect.succeed<ParentNotificationReceipt>({
            delivered: false,
            channel: adapter.channel,
            recipient: payload.recipient,
            sentAtMs: Date.now(),
            error: err.message
          })
        )
      )
    )
})

const ParentNotificationEnvConfig = Config.all({
  webhookUrl: Config.option(Config.String("GAMEBUILDER_PUSH_WEBHOOK_URL")),
  webhookToken: Config.option(Config.Redacted("GAMEBUILDER_PUSH_WEBHOOK_TOKEN")),
  emailApiUrl: Config.option(Config.String("GAMEBUILDER_EMAIL_API_URL")),
  emailApiKey: Config.option(Config.Redacted("GAMEBUILDER_EMAIL_API_KEY")),
  emailFrom: Config.option(Config.String("GAMEBUILDER_EMAIL_FROM")),
  smsApiUrl: Config.option(Config.String("GAMEBUILDER_SMS_API_URL")),
  smsApiKey: Config.option(Config.Redacted("GAMEBUILDER_SMS_API_KEY")),
  smsFrom: Config.option(Config.String("GAMEBUILDER_SMS_FROM"))
})

/**
 * Parses parent-notification provider credentials via Effect `Config` / `Config.Redacted` (#14511).
 */
export const readParentNotificationEnvConfig = Effect.fn(
  "ParentNotificationAdapter.readEnvConfig"
)(function*(env: Record<string, string | undefined> = process.env) {
  return yield* ParentNotificationEnvConfig.parse(ConfigProvider.fromEnv(env)).pipe(
    Effect.catch(() =>
      Effect.succeed({
        webhookUrl: Option.none(),
        webhookToken: Option.none(),
        emailApiUrl: Option.none(),
        emailApiKey: Option.none(),
        emailFrom: Option.none(),
        smsApiUrl: Option.none(),
        smsApiKey: Option.none(),
        smsFrom: Option.none()
      })
    )
  )
})

export const InMemoryNotificationLive = (options?: {
  readonly channel?: NotificationChannel | undefined
  readonly name?: string | undefined
  readonly fail?: boolean | undefined
}): Layer.Layer<ParentNotificationAdapterService> =>
  Layer.succeed(ParentNotificationAdapterService, [new InMemoryNotificationAdapter(options)])

export const WebhookPushLive = (options: {
  readonly webhookUrl: string
  readonly authToken?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly retries?: number | undefined
}): Layer.Layer<ParentNotificationAdapterService> =>
  Layer.succeed(ParentNotificationAdapterService, [
    wrapAdapterWithRetry(new WebhookPushAdapter(options), options.retries ?? 2)
  ])

export const EmailApiLive = (options: {
  readonly apiUrl: string
  readonly apiKey: string
  readonly fromEmail: string
  readonly fetchImpl?: typeof fetch | undefined
  readonly retries?: number | undefined
}): Layer.Layer<ParentNotificationAdapterService> =>
  Layer.succeed(ParentNotificationAdapterService, [
    wrapAdapterWithRetry(new EmailApiAdapter(options), options.retries ?? 2)
  ])

export const SmsApiLive = (options: {
  readonly apiUrl: string
  readonly apiKey: string
  readonly fromNumber: string
  readonly fetchImpl?: typeof fetch | undefined
  readonly retries?: number | undefined
}): Layer.Layer<ParentNotificationAdapterService> =>
  Layer.succeed(ParentNotificationAdapterService, [
    wrapAdapterWithRetry(new SmsApiAdapter(options), options.retries ?? 2)
  ])

export class ParentPermissionsEffectService extends Context.Service<
  ParentPermissionsEffectService,
  ParentPermissionsService
>()("@openagentsinc/gamebuilder/ParentPermissionsEffectService") {}

/**
 * Composes `ParentPermissionsService` from `ParentNotificationAdapterService`
 * and initializes its underlying SQL/in-memory store (#14509).
 */
export const makeParentPermissionsLayer = (
  options: Omit<ParentPermissionsServiceOptions, "adapters"> & {
    readonly adapters?: ReadonlyArray<ParentNotificationAdapter> | undefined
  }
): Layer.Layer<
  ParentPermissionsEffectService,
  NotificationDeliveryError,
  ParentNotificationAdapterService
> =>
  Layer.effect(
    ParentPermissionsEffectService,
    Effect.gen(function* () {
      const injectedAdapters = yield* ParentNotificationAdapterService
      const service = new ParentPermissionsService({
        ...options,
        adapters: options.adapters ?? injectedAdapters
      })
      yield* Effect.tryPromise({
        try: () => service.init(),
        catch: (err) =>
          new NotificationDeliveryError({
            channel: "init",
            recipient: "store",
            message: err instanceof Error ? err.message : String(err)
          })
      })
      return service
    })
  )
