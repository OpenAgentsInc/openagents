/**
 * OpenAgents GameBuilder — Unified Effect v4 Control Plane + Authoritative World Host.
 *
 * Parameterized via environment variables (`PORT`, `DATABASE_URL`, `GCS_BUCKET`,
 * `CONTENT_PACK_FILE`, `CONTENT_PACK_JSON`, `WORLD_TITLE`, `BOT_ASSET_LABEL`,
 * `BOT_GLB_FILE`, `STATIC_DIR`) so private game deployments plug in custom content
 * packs cleanly without modifying the Apache-2.0 engine.
 */

import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  Data,
  Duration,
  Effect,
  Exit,
  FiberMap,
  Layer,
  ManagedRuntime,
  Option,
  Redacted,
  Schedule,
  Schema,
  Scope
} from "effect"
import { loadGameBuilderServerConfig } from "./serverConfig.ts"
import { WebSocketServer, type WebSocket } from "ws"
import {
  CURRENT_PROTOCOL_VERSION,
  CURRENT_SCHEMA_VERSION,
  ClientWireMessageSchema,
  DEFAULT_CONTENT_PACK,
  MIN_SUPPORTED_PROTOCOL_VERSION,
  WorldContentPackSchema,
  buildUtilityBotGlbBytes,
  evaluateWorldSchedule,
  formatScheduleClosedReason,
  fromWorldSnapshot,
  getActorRole,
  isActorBanned,
  isAdminRole,
  isWorldOpenAt,
  migrateWorldSnapshot,
  type NotificationChannel,
  type WorldContentPack
} from "@openagentsinc/worlds"
import { createMemoryDb, createPostgresDb, type WorldsDb } from "./db.ts"
import { createDiskBlobStore, createGcsBlobStore, type WorldBlobStore } from "./gcs.ts"
import {
  LanDiscoveryService,
  startLanWorldHost,
  type LanDiscoveryOptions,
  type LanWorldBeacon,
  type LanWorldHostHandle
} from "./lan-host.ts"
import {
  ParentPermissionsService,
  type ParentNotificationAdapter
} from "./parent-permissions.ts"
import {
  CommunityGateService,
  handleCommunityGateHttpRoute,
  type CommunityEntitlementVerifier
} from "./community-gate.ts"
import type { BackupReason, BackupRetentionPolicy } from "./backups.ts"
import { WorldManager } from "./world-manager.ts"
import {
  ResumableTransferStore,
  handleResumableUploadRoute,
  handleWorldDownloadWithRange,
  handleWorldReconcileRoute
} from "./resumable-transfer.ts"
import { handleCustomContentHttp, type CustomContentLimits } from "./custom-content.ts"

export interface GameBuilderServerOptions {
  readonly port?: number | undefined
  readonly host?: string | undefined
  readonly databaseUrl?: string | undefined
  readonly gcsBucket?: string | undefined
  readonly gcsLocalDir?: string | undefined
  readonly staticDir?: string | undefined
  readonly ticketSecret?: string | undefined
  readonly ticketTtlMs?: number | undefined
  readonly communityVerifier?: CommunityEntitlementVerifier | undefined
  readonly idleFlushMs?: number | undefined
  readonly scheduleCheckIntervalMs?: number | undefined
  readonly backupPolicy?: Partial<BackupRetentionPolicy> | undefined
  readonly now?: (() => number) | undefined
  readonly contentPack?: WorldContentPack | undefined
  readonly botGlbFile?: string | undefined
  readonly lanDiscovery?: boolean | LanDiscoveryOptions | undefined
  readonly parentNotificationAdapters?: ReadonlyArray<ParentNotificationAdapter> | undefined
  readonly parentRequestTtlMs?: number | undefined
  readonly customContentLimits?: CustomContentLimits | undefined
}

export interface GameBuilderServerHandle {
  readonly server: http.Server
  readonly wss: WebSocketServer
  readonly manager: WorldManager
  readonly parentPermissions: ParentPermissionsService
  readonly communityGate: CommunityGateService
  readonly db: WorldsDb
  readonly blobs: WorldBlobStore
  readonly contentPack: WorldContentPack
  readonly lanDiscovery: LanDiscoveryService | null
  readonly port: number
  readonly url: string
  readonly close: () => Promise<void>
}

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".glb": "model/gltf-binary",
  ".ogg": "audio/ogg",
  ".woff2": "font/woff2",
  ".md": "text/markdown; charset=utf-8",
  ".wasm": "application/wasm",
  ".zip": "application/zip"
}

const loadContentPackFromEnv = (): WorldContentPack => {
  const envCfg = loadGameBuilderServerConfig(process.env)
  let pack: WorldContentPack = DEFAULT_CONTENT_PACK
  const fileEnv = Option.getOrUndefined(envCfg.contentPackFile)
  const jsonEnv = Option.getOrUndefined(envCfg.contentPackJson)
  if (fileEnv && fs.existsSync(fileEnv)) {
    const raw = JSON.parse(fs.readFileSync(fileEnv, "utf8")) as unknown
    pack = Schema.decodeUnknownSync(WorldContentPackSchema)(raw)
  } else if (jsonEnv) {
    const raw = JSON.parse(jsonEnv) as unknown
    pack = Schema.decodeUnknownSync(WorldContentPackSchema)(raw)
  }
  return {
    ...pack,
    brandTitle: Option.getOrElse(envCfg.worldTitle, () => pack.brandTitle),
    defaultSeed: Option.getOrElse(envCfg.defaultSeed, () => pack.defaultSeed),
    botAssetLabel: Option.getOrElse(envCfg.botAssetLabel, () => pack.botAssetLabel)
  }
}

const readJsonBody = async (req: http.IncomingMessage, maxBytes = 4 * 1024 * 1024): Promise<Record<string, unknown>> => {
  const chunks: Array<Buffer> = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.byteLength
    if (total > maxBytes) {
      throw new Error("Request body too large")
    }
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString("utf8").trim()
  if (!text) return {}
  return JSON.parse(text) as Record<string, unknown>
}

const sendJson = (res: http.ServerResponse, status: number, body: unknown): void => {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Actor-Id, X-Chunk-Sha256, Range, If-Range",
    "Access-Control-Allow-Methods": "GET, POST, PUT, HEAD, OPTIONS",
    "Access-Control-Expose-Headers": "ETag, Content-Range, Accept-Ranges, Content-Length, X-Content-Sha256"
  })
  res.end(payload)
}

export const createGameBuilderServer = async (
  options: GameBuilderServerOptions = {}
): Promise<GameBuilderServerHandle> => {
  const envCfg = loadGameBuilderServerConfig(process.env)
  const contentPack = options.contentPack ?? loadContentPackFromEnv()

  const db: WorldsDb = options.databaseUrl
    ? createPostgresDb(options.databaseUrl)
    : createMemoryDb()
  await db.init()

  const blobs: WorldBlobStore = options.gcsBucket
    ? createGcsBlobStore(options.gcsBucket)
    : createDiskBlobStore(options.gcsLocalDir ?? path.resolve(process.cwd(), ".local-gcs"))

  const ticketSecret = options.ticketSecret ?? Redacted.value(envCfg.ticketSecret)
  const communityGate = new CommunityGateService({
    ticketSecret,
    verifier: options.communityVerifier,
    ticketTtlMs: options.ticketTtlMs
  })

  const manager = new WorldManager({
    db,
    blobs,
    contentPack,
    communityGate,
    idleFlushMs: options.idleFlushMs ?? 60_000,
    scheduleCheckIntervalMs: options.scheduleCheckIntervalMs,
    backupPolicy: options.backupPolicy,
    now: options.now
  })
  const transfers = new ResumableTransferStore(blobs)

  const parentPermissions = new ParentPermissionsService({
    db,
    adapters: options.parentNotificationAdapters,
    requestTtlMs: options.parentRequestTtlMs,
    now: options.now,
    emitSse: (channelKey, eventName, payload) => manager.emitSse(channelKey, eventName, payload),
    kickActorFromWorlds: (actorId, shouldKick, reason) =>
      manager.kickActorFromWorlds(actorId, shouldKick, reason),
    resolveWorldInfo: async (worldId) => {
      const snap = await manager.getWorldSnapshot(worldId)
      if (!snap) return null
      return {
        worldId: snap.manifest.worldId,
        worldName: snap.manifest.name,
        hostActorId: snap.manifest.ownerActorId,
        hostName: snap.manifest.ownerName
      }
    }
  })
  await parentPermissions.init()
  manager.setParentAccessCheck((input) => parentPermissions.checkWebSocketAccess(input))
  const botGlbPathOverride = options.botGlbFile ?? Option.getOrUndefined(envCfg.botGlbFile)
  const botGlbBytes =
    botGlbPathOverride && fs.existsSync(botGlbPathOverride)
      ? fs.readFileSync(botGlbPathOverride)
      : Buffer.from(buildUtilityBotGlbBytes(`${contentPack.id}-glb-v1`))

  const here = path.dirname(fileURLToPath(import.meta.url))
  const defaultStaticDir = fs.existsSync(path.resolve(here, "../web"))
    ? path.resolve(here, "../web")
    : path.resolve(process.cwd(), "apps/gamebuilder/dist/web")
  const staticDir = options.staticDir ?? Option.getOrElse(envCfg.staticDir, () => defaultStaticDir)

  const managedLanHosts = new Map<string, LanWorldHostHandle>()
  const lanDiscovery =
    options.lanDiscovery === false
      ? null
      : new LanDiscoveryService(
          typeof options.lanDiscovery === "object" ? options.lanDiscovery : undefined
        )
  if (lanDiscovery) {
    await lanDiscovery.start()
  }

  const serverRuntime = ManagedRuntime.make(Layer.empty)
  const serverScope = serverRuntime.runSync(Scope.make())
  const sseKeepaliveFibers = serverRuntime.runSync(
    FiberMap.make<number, unknown, never>().pipe(Scope.provide(serverScope))
  )
  let nextSseConnId = 1

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`)
      const pathname = urlObj.pathname
      const method = req.method ?? "GET"

      if (method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Actor-Id, X-Chunk-Sha256, Range, If-Range",
          "Access-Control-Allow-Methods": "GET, POST, PUT, HEAD, OPTIONS",
          "Access-Control-Expose-Headers": "ETag, Content-Range, Accept-Ranges, Content-Length, X-Content-Sha256"
        })
        res.end()
        return
      }

      if (pathname.startsWith("/api/transfers/uploads")) {
        const handled = await handleResumableUploadRoute(
          req,
          res,
          method,
          pathname,
          transfers,
          manager,
          readJsonBody
        )
        if (handled) return
      }

      // ---- Health & Graceful Drain ----
      if ((method === "GET" || method === "HEAD") && (pathname === "/healthz" || pathname === "/api/health")) {
        const payload = JSON.stringify({
          ok: true,
          service: "openagents-gamebuilder",
          contentPack: contentPack.id,
          protocolVersion: CURRENT_PROTOCOL_VERSION,
          minProtocolVersion: MIN_SUPPORTED_PROTOCOL_VERSION,
          schemaVersion: CURRENT_SCHEMA_VERSION,
          db: db.kind,
          blobs: blobs.kind,
          activeWorlds: manager.activeWorldCount(),
          draining: manager.isDraining()
        })
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": "*"
        })
        res.end(method === "HEAD" ? undefined : payload)
        return
      }

      if (method === "POST" && pathname === "/drain") {
        const result = await manager.drainAll()
        sendJson(res, 200, { ok: true, ...result })
        return
      }

      // ---- Binary GLB Bot Asset ----
      if (
        (method === "GET" || method === "HEAD") &&
        (pathname === "/assets/bot.glb" || pathname === contentPack.botGlbPath)
      ) {
        res.writeHead(200, {
          "Content-Type": "model/gltf-binary",
          "Content-Length": botGlbBytes.byteLength,
          "Cache-Control": "public, max-age=3600",
          "Access-Control-Allow-Origin": "*"
        })
        res.end(method === "HEAD" ? undefined : botGlbBytes)
        return
      }

      // ---- Active Content Pack & Starter Templates ----
      if (method === "GET" && pathname === "/api/content-pack") {
        sendJson(res, 200, { contentPack })
        return
      }

      if (method === "GET" && pathname === "/api/starters") {
        sendJson(res, 200, { starters: contentPack.starterTemplates })
        return
      }

      // ---- LAN Discovery & Local Host Mode ----
      if (method === "GET" && pathname === "/api/lan/worlds") {
        const byId = new Map<string, LanWorldBeacon>()
        if (lanDiscovery) {
          for (const peer of lanDiscovery.listPeers()) {
            byId.set(peer.worldId, peer)
          }
        }
        const localHosts = Array.from(managedLanHosts.values()).map((h) => h.getInfo())
        const nowMs = Date.now()
        for (const info of localHosts) {
          byId.set(info.worldId, {
            worldId: info.worldId,
            worldName: info.worldName,
            hostName: info.hostName,
            inviteCode: info.inviteCode,
            lanUrl: info.lanUrl,
            wsUrl: info.wsUrl,
            playerCount: info.playerCount,
            seed: info.seed,
            protocolVersion: info.protocolVersion,
            lastSeenMs: nowMs
          })
        }
        sendJson(res, 200, {
          worlds: Array.from(byId.values()),
          localHosts
        })
        return
      }

      if (method === "POST" && pathname === "/api/lan/host") {
        const body = await readJsonBody(req)
        if (body.stop === true && typeof body.worldId === "string") {
          const existing = managedLanHosts.get(body.worldId)
          if (existing) {
            managedLanHosts.delete(body.worldId)
            await existing.close()
          }
          sendJson(res, 200, { ok: true, stopped: true, worldId: body.worldId })
          return
        }

        let snapshot = body.snapshot
          ? migrateWorldSnapshot(body.snapshot).snapshot
          : undefined
        if (!snapshot && typeof body.worldId === "string" && body.worldId) {
          snapshot = (await manager.getWorldSnapshot(body.worldId)) ?? undefined
        }

        const requestedWorldId = snapshot?.manifest.worldId ?? (typeof body.worldId === "string" ? body.worldId : undefined)
        if (requestedWorldId && managedLanHosts.has(requestedWorldId)) {
          const running = managedLanHosts.get(requestedWorldId)!
          const info = running.getInfo()
          sendJson(res, 200, {
            ok: true,
            host: info,
            worldId: running.worldId,
            inviteCode: running.inviteCode,
            lanUrl: running.lanUrl,
            wsUrl: running.wsUrl,
            qrSvg: running.qrSvg
          })
          return
        }

        const lanHost = await startLanWorldHost({
          host: typeof body.host === "string" ? body.host : "0.0.0.0",
          port: typeof body.port === "number" ? body.port : 0,
          advertiseIp: typeof body.advertiseIp === "string" ? body.advertiseIp : undefined,
          snapshot,
          worldName: typeof body.name === "string" ? body.name : undefined,
          seed: typeof body.seed === "string" ? body.seed : undefined,
          hostName: typeof body.hostName === "string"
            ? body.hostName
            : typeof body.ownerName === "string"
              ? body.ownerName
              : undefined,
          ownerActorId: typeof body.ownerActorId === "string" ? body.ownerActorId : undefined,
          ownerPubKey: typeof body.ownerPubKey === "string" ? body.ownerPubKey : undefined,
          starterTemplateId: typeof body.starterTemplateId === "string" ? body.starterTemplateId : undefined,
          contentPack,
          staticDir,
          enableDiscovery: lanDiscovery !== null,
          discovery: lanDiscovery ?? undefined
        })
        managedLanHosts.set(lanHost.worldId, lanHost)
        const info = lanHost.getInfo()
        sendJson(res, 200, {
          ok: true,
          host: info,
          worldId: lanHost.worldId,
          inviteCode: lanHost.inviteCode,
          lanUrl: lanHost.lanUrl,
          wsUrl: lanHost.wsUrl,
          qrSvg: lanHost.qrSvg
        })
        return
      }

      // ---- Live Server-Sent Events (Parent 1-Tap Approval Instant Unlock) ----
      if (method === "GET" && pathname === "/api/events") {
        const actorId = urlObj.searchParams.get("actorId")
        const requestId = urlObj.searchParams.get("requestId")
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
          "Access-Control-Allow-Origin": "*"
        })
        res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`)

        const unsubs: Array<() => void> = []
        const push = (eventName: string, data: unknown) => {
          res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`)
        }
        if (actorId) unsubs.push(manager.subscribeSse(`actor:${actorId}`, push))
        if (requestId) unsubs.push(manager.subscribeSse(`request:${requestId}`, push))

        const connId = nextSseConnId++
        serverRuntime.runFork(
          FiberMap.run(
            sseKeepaliveFibers,
            connId,
            Effect.sleep(Duration.seconds(20)).pipe(
              Effect.andThen(
                Effect.repeat(
                  Effect.sync(() => {
                    if (!res.writableEnded && !res.destroyed) {
                      res.write(": keepalive\n\n")
                    }
                  }),
                  Schedule.spaced(Duration.seconds(20))
                )
              )
            )
          )
        )

        req.on("close", () => {
          serverRuntime.runFork(FiberMap.remove(sseKeepaliveFibers, connId))
          for (const u of unsubs) u()
        })
        return
      }

      // ---- List / Publish / Create Worlds ----
      if (method === "GET" && pathname === "/api/worlds") {
        const worlds = await db.listRecentWorlds(25)
        sendJson(res, 200, { worlds })
        return
      }

      if (method === "POST" && pathname === "/api/worlds") {
        const body = await readJsonBody(req)
        const rawSnapshot =
          body.snapshot && typeof body.snapshot === "object"
            ? (body.snapshot as Record<string, unknown>)
            : undefined
        const migratedPreview = rawSnapshot
          ? migrateWorldSnapshot(rawSnapshot).snapshot
          : undefined
        const created = await manager.publishOrCreateWorld({
          snapshot: rawSnapshot,
          name: typeof body.name === "string" ? body.name : undefined,
          seed: typeof body.seed === "string" ? body.seed : undefined,
          ownerActorId:
            typeof body.ownerActorId === "string" && body.ownerActorId
              ? body.ownerActorId
              : migratedPreview?.manifest.ownerActorId ?? `owner_${crypto.randomBytes(4).toString("hex")}`,
          ownerName:
            typeof body.ownerName === "string" && body.ownerName
              ? body.ownerName
              : migratedPreview?.manifest.ownerName ?? "Host",
          ownerPubKey: typeof body.ownerPubKey === "string" ? body.ownerPubKey : undefined,
          starterTemplateId:
            typeof body.starterTemplateId === "string" ? body.starterTemplateId : undefined
        })
        const proto = req.headers["x-forwarded-proto"] ?? "http"
        const origin = `${proto}://${req.headers.host ?? "localhost"}`
        sendJson(res, 200, {
          worldId: created.manifest.worldId,
          inviteCode: created.manifest.inviteCode,
          inviteUrl: `${origin}/j/${created.manifest.inviteCode}`,
          snapshot: created
        })
        return
      }

      // ---- Resolve Invite Code ----
      const inviteMatch = /^\/api\/invites\/([A-Za-z0-9_-]+)$/.exec(pathname)
      if (method === "GET" && inviteMatch) {
        const code = inviteMatch[1]!
        const world = await db.getWorldByInviteCode(code)
        if (!world) {
          sendJson(res, 404, { error: "Invite code not found" })
          return
        }
        sendJson(res, 200, { world })
        return
      }

      // ---- Community & Classroom Access Gate Endpoints (/api/worlds/:id/gate/:action) ----
      const gateSubMatch = /^\/api\/worlds\/([^/]+)\/gate\/([^/]+)$/.exec(pathname)
      if (gateSubMatch) {
        const worldId = decodeURIComponent(gateSubMatch[1]!)
        const action = decodeURIComponent(gateSubMatch[2]!)
        const body = method === "POST" ? await readJsonBody(req) : {}
        const result = await handleCommunityGateHttpRoute(manager, worldId, action, method, body)
        sendJson(res, result.status, result.body)
        return
      }

      // ---- Custom Assets & Sandboxed Mods (/api/worlds/:id/content/...) ----
      if (
        await handleCustomContentHttp(
          req,
          res,
          urlObj,
          method,
          {
            blobs,
            now: manager.now,
            getWorldState: (worldId) => manager.getWorldState(worldId),
            commitWorldState: (worldId, nextState, opts) =>
              manager.commitWorldState(worldId, nextState, opts)
          },
          options.customContentLimits
        )
      ) {
        return
      }

      // ---- World Details, Join, Download .e3dworld.zip, Audit, Stream Chat, Twitch ----
      const worldSubMatch = /^\/api\/worlds\/([^/]+)(?:\/([^/]+))?$/.exec(pathname)
      if (worldSubMatch) {
        const worldId = decodeURIComponent(worldSubMatch[1]!)
        const sub = worldSubMatch[2]

        if (method === "GET" && !sub) {
          const snap = await manager.getWorldSnapshot(worldId)
          if (!snap) {
            sendJson(res, 404, { error: "World not found" })
            return
          }
          sendJson(res, 200, {
            snapshot: snap,
            twitchChannel: manager.twitch.getConnectedChannel(worldId)
          })
          return
        }

        if ((method === "GET" || method === "HEAD") && sub === "download") {
          await handleWorldDownloadWithRange(req, res, method, worldId, manager)
          return
        }

        if (method === "POST" && sub === "reconcile") {
          await handleWorldReconcileRoute(req, res, worldId, manager, readJsonBody)
          return
        }

        if (method === "GET" && sub === "audit") {
          const targetId = urlObj.searchParams.get("targetId") ?? undefined
          const actorId = urlObj.searchParams.get("actorId") ?? undefined
          const limit = Number(urlObj.searchParams.get("limit") ?? 50)
          const entries = await db.queryAuditLog(worldId, { targetId, actorId, limit })
          sendJson(res, 200, { entries })
          return
        }

        if (method === "GET" && sub === "backups") {
          const limit = Number(urlObj.searchParams.get("limit") ?? 100)
          const backups = await manager.listWorldBackups(worldId, Number.isFinite(limit) ? limit : 100)
          if (!backups) {
            sendJson(res, 404, { error: "World not found" })
            return
          }
          sendJson(res, 200, { worldId, backups })
          return
        }

        if (method === "POST" && sub === "backups") {
          const body = await readJsonBody(req)
          const validReasons = new Set<BackupReason>([
            "auto",
            "hourly",
            "daily",
            "pre_migration",
            "pre_restore",
            "manual",
            "offline_sync"
          ])
          const reason =
            typeof body.reason === "string" && validReasons.has(body.reason as BackupReason)
              ? (body.reason as BackupReason)
              : "manual"
          const created = await manager.createWorldBackup(worldId, {
            reason,
            actorId: typeof body.actorId === "string" ? body.actorId : undefined,
            actorName: typeof body.actorName === "string" ? body.actorName : undefined,
            snapshot:
              body.snapshot && typeof body.snapshot === "object"
                ? (body.snapshot as Record<string, unknown>)
                : undefined
          })
          if (!created.ok) {
            sendJson(res, created.status, { error: created.error })
            return
          }
          sendJson(res, 200, { ok: true, worldId, backup: created.backup })
          return
        }

        if (method === "POST" && sub === "restore") {
          const body = await readJsonBody(req)
          const result = await manager.restoreWorldBackup(worldId, {
            backupId: typeof body.backupId === "string" ? body.backupId : "",
            actorId: typeof body.actorId === "string" ? body.actorId : "",
            actorName: typeof body.actorName === "string" ? body.actorName : undefined,
            cloneAsNewWorld: Boolean(body.cloneAsNewWorld),
            cloneName: typeof body.cloneName === "string" ? body.cloneName : undefined
          })
          if (!result.ok) {
            sendJson(res, result.status, { error: result.error })
            return
          }
          const proto = req.headers["x-forwarded-proto"] ?? "http"
          const origin = `${proto}://${req.headers.host ?? "localhost"}`
          sendJson(res, 200, {
            ok: true,
            cloned: result.cloned,
            worldId: result.worldId,
            inviteCode: result.inviteCode,
            inviteUrl: `${origin}/j/${result.inviteCode}`,
            safetyBackup: result.safetyBackup,
            restoredBackup: result.restoredBackup,
            snapshot: result.snapshot
          })
          return
        }

        if (method === "POST" && sub === "join") {
          const body = await readJsonBody(req)
          const actorId = String(body.actorId ?? "")
          const displayName = String(body.displayName ?? "Explorer").trim().slice(0, 28) || "Explorer"
          const pubKey = String(body.pubKey ?? `ed25519:${actorId}`)
          const childMode = Boolean(body.childMode)

          const snap = await manager.getWorldSnapshot(worldId)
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
            sendJson(res, 403, {
              error: "World is locked.",
              code: "WORLD_LOCKED"
            })
            return
          }
          const nowMs = manager.now()
          if (
            simState.manifest.accessState === "scheduled" &&
            !isAdminRole(role) &&
            !isWorldOpenAt(simState.manifest, nowMs)
          ) {
            const evaluation = simState.manifest.schedule
              ? evaluateWorldSchedule(simState.manifest.schedule, nowMs)
              : null
            sendJson(res, 403, {
              error: formatScheduleClosedReason(simState.manifest, nowMs),
              code: "WORLD_SCHEDULED_CLOSED",
              nextOpenAtMs: evaluation?.nextOpenAtMs ?? null
            })
            return
          }
          if (childMode && !isAdminRole(role)) {
            const proto = req.headers["x-forwarded-proto"] ?? "http"
            const origin = `${proto}://${req.headers.host ?? "localhost"}`
            const channelRaw = body.notificationChannel
            const notificationChannel: NotificationChannel | undefined =
              channelRaw === "push" ||
              channelRaw === "email" ||
              channelRaw === "sms" ||
              channelRaw === "magic_link"
                ? channelRaw
                : undefined
            const authz = await parentPermissions.authorizeOrRequestChildJoin({
              worldId,
              worldName: snap.manifest.name,
              inviteCode: snap.manifest.inviteCode,
              hostActorId: snap.manifest.ownerActorId,
              hostName: snap.manifest.ownerName,
              childActorId: actorId,
              childName: displayName,
              parentContact: typeof body.parentContact === "string" ? body.parentContact : undefined,
              notificationChannel,
              origin
            })
            if (!authz.allowed) {
              sendJson(res, 202, {
                requiresParentApproval: true,
                request: authz.request,
                parentApprovalUrl: authz.parentApprovalUrl,
                notifications: authz.notifications
              })
              return
            }
          }

          const verified = await communityGate.verifyAndIssueSeat(simState, {
            actorId,
            displayName,
            pubKey,
            handle: typeof body.handle === "string" ? body.handle : undefined,
            provider: typeof body.provider === "string" ? (body.provider as "twitch" | "youtube" | "patreon" | "google_classroom") : undefined,
            accessToken: typeof body.accessToken === "string" ? body.accessToken : undefined,
            userId: typeof body.userId === "string" ? body.userId : undefined,
            classCode: typeof body.classCode === "string" ? body.classCode : undefined,
            inviteCode: typeof body.inviteCode === "string" ? body.inviteCode : undefined,
            seatTicket: typeof body.seatTicket === "string" ? body.seatTicket : undefined
          })
          if (!verified.ok) {
            sendJson(res, verified.status, {
              error: verified.error,
              code: verified.code,
              ...(verified.instructions !== undefined ? { instructions: verified.instructions } : {})
            })
            return
          }

          await manager.ensureWorldLoaded(worldId)
          sendJson(res, 200, {
            worldId,
            actorId: verified.actorId,
            role: verified.role,
            seatKind: verified.seatKind,
            seatTicket: verified.seatTicket,
            expiresAtMs: verified.expiresAtMs,
            wsPath: `/ws/${encodeURIComponent(worldId)}`
          })
          return
        }

        if (method === "POST" && sub === "stream-chat") {
          const body = await readJsonBody(req)
          const resChat = await manager.injectStreamChat(worldId, {
            source: body.source === "twitch" ? "twitch" : "demo",
            channel: String(body.channel ?? "gamebuilder_live"),
            sender: String(body.sender ?? "Viewer"),
            badge: typeof body.badge === "string" ? body.badge : "SUB",
            text: String(body.text ?? "")
          })
          sendJson(res, resChat.ok ? 200 : 429, resChat)
          return
        }

        if (method === "POST" && sub === "twitch") {
          const body = await readJsonBody(req)
          const channel = typeof body.channel === "string" ? body.channel.trim() : ""
          if (!channel) {
            manager.twitch.disconnect(worldId)
            sendJson(res, 200, { connected: false, channel: null })
            return
          }
          const connected = manager.connectTwitchChannel(worldId, channel)
          sendJson(res, 200, { connected: true, channel: connected.channel })
          return
        }
      }

      // ---- Parent 1-Tap Approval, Revocation & Audit Endpoints ----
      const parentGetMatch = /^\/api\/parent\/requests\/([^/]+)$/.exec(pathname)
      if (method === "GET" && parentGetMatch) {
        const requestId = decodeURIComponent(parentGetMatch[1]!)
        const result = await parentPermissions.getApprovalRequest(requestId)
        sendJson(
          res,
          result.status,
          result.ok
            ? { request: result.request }
            : { error: result.error, code: result.code, ...(result.request ? { request: result.request } : {}) }
        )
        return
      }

      if (method === "POST" && pathname === "/api/parent/approve") {
        const body = await readJsonBody(req)
        const requestId = String(body.requestId ?? "")
        const decision = body.decision === "denied" ? "denied" : "approved"
        const result = await parentPermissions.resolveApprovalRequest({
          requestId,
          decision,
          scope: body.scope,
          expiresInMs: body.expiresInMs,
          parentContact: typeof body.parentContact === "string" ? body.parentContact : undefined
        })
        sendJson(
          res,
          result.status,
          result.ok
            ? { ok: true, request: result.request, ...(result.grant ? { grant: result.grant } : {}) }
            : { error: result.error, code: result.code, ...(result.request ? { request: result.request } : {}) }
        )
        return
      }

      if (method === "POST" && pathname === "/api/parent/revoke") {
        const body = await readJsonBody(req)
        const result = await parentPermissions.revokeGrants({
          grantId: typeof body.grantId === "string" ? body.grantId : undefined,
          childActorId: typeof body.childActorId === "string" ? body.childActorId : undefined,
          worldId: typeof body.worldId === "string" ? body.worldId : undefined,
          hostActorId: typeof body.hostActorId === "string" ? body.hostActorId : undefined,
          reason: typeof body.reason === "string" ? body.reason : undefined
        })
        sendJson(res, result.status, result)
        return
      }

      if (method === "GET" && pathname === "/api/parent/audit") {
        const childActorId = urlObj.searchParams.get("childActorId") ?? undefined
        const limitRaw = urlObj.searchParams.get("limit")
        const limit = limitRaw ? Number(limitRaw) : undefined
        const includeRevoked = urlObj.searchParams.get("includeRevoked") !== "false"
        const data = await parentPermissions.queryAuditAndGrants({
          childActorId,
          limit,
          includeRevoked
        })
        sendJson(res, 200, data)
        return
      }

      if (method === "GET" && pathname === "/api/parent/grants") {
        const childActorId = urlObj.searchParams.get("childActorId") ?? undefined
        const includeRevoked = urlObj.searchParams.get("includeRevoked") === "true"
        const data = await parentPermissions.queryAuditAndGrants({
          childActorId,
          includeRevoked
        })
        sendJson(res, 200, { grants: data.grants })
        return
      }

      // ---- Static SPA Files (apps/gamebuilder/dist/web) ----
      if ((method === "GET" || method === "HEAD") && fs.existsSync(staticDir)) {
        const cleanRel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "")
        const candidate = path.resolve(staticDir, cleanRel)
        if (candidate.startsWith(staticDir) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          const ext = path.extname(candidate).toLowerCase()
          res.writeHead(200, {
            "Content-Type": MIME_BY_EXT[ext] ?? "application/octet-stream",
            "Cache-Control": cleanRel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache"
          })
          if (method === "HEAD") {
            res.end()
          } else {
            fs.createReadStream(candidate).pipe(res)
          }
          return
        }
        const indexHtml = path.join(staticDir, "index.html")
        if (fs.existsSync(indexHtml)) {
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-cache"
          })
          if (method === "HEAD") {
            res.end()
          } else {
            fs.createReadStream(indexHtml).pipe(res)
          }
          return
        }
      }

      sendJson(res, 404, { error: "Not found" })
    } catch (err) {
      serverRuntime.runFork(
        Effect.logError(
          `[gamebuilder] HTTP error: ${err instanceof Error ? err.message : String(err)}`
        )
      )
      sendJson(res, 500, { error: err instanceof Error ? err.message : "Internal server error" })
    }
  })

  // ---- Authoritative WebSocket Upgrade Handler (/ws/:worldId) ----
  const wss = new WebSocketServer({ noServer: true })

  server.on("upgrade", (req, socket, head) => {
    const urlObj = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`)
    const match = /^\/ws\/([^/]+)$/.exec(urlObj.pathname)
    if (!match) {
      socket.destroy()
      return
    }
    const worldId = decodeURIComponent(match[1]!)
    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      let boundActorId: string | null = null

      ws.on("message", async (raw) => {
        try {
          const parsed = JSON.parse(raw.toString("utf8"))
          const msg = Schema.decodeUnknownSync(ClientWireMessageSchema)(parsed)

          switch (msg.type) {
            case "Hello":
              boundActorId = msg.actorId
              await manager.handleClientConnect(worldId, ws, msg)
              break
            case "Resume":
              boundActorId = msg.actorId
              await manager.handleClientConnect(worldId, ws, msg)
              break
            case "Input":
              manager.handleClientInput(worldId, msg.frame)
              break
            case "Command":
              await manager.handleClientCommand(worldId, ws, msg.command)
              break
            case "AuditQuery":
              await manager.handleAuditQuery(worldId, ws, msg.requestId, {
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
          manager.handleClientDisconnect(worldId, boundActorId, ws)
        }
      })
    })
  })

  const port = options.port ?? envCfg.port
  const host = options.host ?? envCfg.host

  const listenServerEffect = Effect.callback<void, GameBuilderServerIoError>((resume) => {
    let settled = false
    const cleanup = (): void => {
      server.off("error", onError)
      server.off("listening", onListening)
    }
    const onError = (err: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(Effect.fail(new GameBuilderServerIoError({ message: err.message, cause: err })))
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
    return Effect.sync(() => {
      settled = true
      cleanup()
      try {
        server.close()
      } catch (err) {
        serverRuntime.runFork(
          Effect.logDebug(
            `[gamebuilder] server close on listen interrupt ignored: ${err instanceof Error ? err.message : String(err)}`
          )
        )
      }
    })
  })

  await serverRuntime.runPromise(listenServerEffect)

  const addr = server.address()
  const actualPort = typeof addr === "object" && addr ? addr.port : port
  const url = `http://127.0.0.1:${actualPort}`

  return {
    server,
    wss,
    manager,
    parentPermissions,
    communityGate,
    db,
    blobs,
    contentPack,
    lanDiscovery,
    port: actualPort,
    url,
    close: async () => {
      await serverRuntime.runPromise(
        Effect.gen(function* () {
          for (const lanHost of managedLanHosts.values()) {
            yield* Effect.tryPromise({
              try: () => lanHost.close(),
              catch: (err) => (err instanceof Error ? err.message : String(err))
            }).pipe(
              Effect.catch((msg) =>
                Effect.logDebug(`[gamebuilder] managed LAN host close error: ${msg}`)
              )
            )
          }
          managedLanHosts.clear()
          if (lanDiscovery) {
            yield* lanDiscovery.stopEffect({ sendBye: true })
          }
          yield* FiberMap.clear(sseKeepaliveFibers)
          yield* Scope.close(serverScope, Exit.void)
          yield* Effect.promise(() => manager.drainAll())
          yield* Effect.callback<void>((resume) => {
            let settled = false
            wss.close(() => {
              if (settled) return
              settled = true
              resume(Effect.void)
            })
            return Effect.sync(() => {
              settled = true
            })
          })
          server.closeAllConnections?.()
          yield* Effect.callback<void>((resume) => {
            let settled = false
            server.close(() => {
              if (settled) return
              settled = true
              resume(Effect.void)
            })
            return Effect.sync(() => {
              settled = true
            })
          })
          yield* Effect.promise(() => db.close())
        })
      )
      await serverRuntime.dispose()
    }
  }
}

class GameBuilderServerIoError extends Data.TaggedError("GameBuilderServerIoError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const isMain =
  typeof process !== "undefined" &&
  process.argv[1] &&
  (process.argv[1].endsWith("index.ts") || process.argv[1].endsWith("index.js"))

if (isMain) {
  const mainCfg = loadGameBuilderServerConfig(process.env)
  const mainProgram = Effect.gen(function* () {
    const handle = yield* Effect.tryPromise({
      try: () =>
        createGameBuilderServer({
          port: mainCfg.port,
          host: mainCfg.host,
          databaseUrl: Option.match(mainCfg.databaseUrl, {
            onNone: () => undefined,
            onSome: (r) => Redacted.value(r)
          }),
          gcsBucket: Option.getOrUndefined(mainCfg.gcsBucket),
          gcsLocalDir: Option.getOrUndefined(mainCfg.gcsLocalDir),
          staticDir: Option.getOrUndefined(mainCfg.staticDir)
        }),
      catch: (err) =>
        new GameBuilderServerIoError({
          message: err instanceof Error ? err.message : String(err),
          cause: err
        })
    })
    yield* Effect.logInfo(
      `[openagents-gamebuilder] listening on :${handle.port} (pack=${handle.contentPack.id}, db=${handle.db.kind}, blobs=${handle.blobs.kind})`
    )
    const ctx = yield* Effect.context<never>()
    const runFork = Effect.runForkWith(ctx)
    const shutdown = () => {
      runFork(
        Effect.logInfo(
          "[openagents-gamebuilder] SIGTERM received — draining active worlds..."
        ).pipe(
          Effect.andThen(Effect.promise(() => handle.close())),
          Effect.andThen(
            Effect.sync((): void => {
              process.exit(0)
            })
          )
        )
      )
    }
    process.on("SIGTERM", shutdown)
    process.on("SIGINT", shutdown)
  }).pipe(
    Effect.catch((err) =>
      Effect.logError(
        `[openagents-gamebuilder] fatal startup error: ${err.message}`
      ).pipe(
        Effect.andThen(
          Effect.sync((): void => {
            process.exit(1)
          })
        )
      )
    )
  )
  Effect.runFork(mainProgram)
}
