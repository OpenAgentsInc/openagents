import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
import WebSocket from "ws"
import {
  applyWorldCommand,
  createWorldState,
  toWorldSnapshot,
  type AuditEntry,
  type ServerWireMessage,
  type WorldSnapshot
} from "@openagentsinc/worlds"
import { createMemoryDb } from "../src/server/db.ts"
import { createDiskBlobStore } from "../src/server/gcs.ts"
import { WorldBackupService, selectBackupsToPrune } from "../src/server/backups.ts"
import { createGameBuilderServer, type GameBuilderServerHandle } from "../src/server/index.ts"
import {
  createNodeFilesystemWorldStorage,
  getStoragePersistenceStatus,
  requestPersistentStorage,
  setNativeWorldStorageBridge,
  syncOfflineWorldBackup,
  type WorldBackupSummary
} from "../src/web/backup-storage.ts"
import {
  getOrCreateGuestIdentity,
  listLocalWorlds,
  loadLastLocalWorld,
  loadWorldLocal,
  saveWorldLocal
} from "../src/web/storage.ts"

const waitForMessage = (
  ws: WebSocket,
  predicate: (msg: ServerWireMessage) => boolean,
  timeoutMs = 5000
): Promise<ServerWireMessage> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off("message", onMsg)
      reject(new Error("Timed out waiting for WebSocket message"))
    }, timeoutMs)
    const onMsg = (buf: WebSocket.RawData) => {
      const msg = JSON.parse(buf.toString("utf8")) as ServerWireMessage
      if (predicate(msg)) {
        clearTimeout(timer)
        ws.off("message", onMsg)
        resolve(msg)
      }
    }
    ws.on("message", onMsg)
  })

describe("@openagentsinc/gamebuilder — Versioned Backups, Restore, Clone & Reinstall-Safe Storage (#14480)", () => {
  let srv: GameBuilderServerHandle
  let tmpGcsDir: string
  let clockMs = Date.UTC(2026, 5, 1, 12, 0, 0)

  beforeAll(async () => {
    tmpGcsDir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-backups-test-"))
    srv = await createGameBuilderServer({
      port: 0,
      host: "127.0.0.1",
      gcsLocalDir: tmpGcsDir,
      idleFlushMs: 60_000,
      now: () => clockMs
    })
  })

  afterEach(() => {
    setNativeWorldStorageBridge(null)
  })

  afterAll(async () => {
    await srv.close()
    fs.rmSync(tmpGcsDir, { recursive: true, force: true })
  })

  it("creates rolling hourly/daily/auto snapshots and prunes old buckets while preserving safety backups", async () => {
    const unitDir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-retention-"))
    try {
      const db = createMemoryDb()
      const blobs = createDiskBlobStore(unitDir)
      let nowMs = Date.UTC(2026, 6, 1, 0, 0, 0)
      const service = new WorldBackupService({
        db,
        blobs,
        now: () => nowMs,
        policy: {
          maxAuto: 3,
          maxHourly: 4,
          maxDaily: 3,
          maxPreMigration: 2,
          maxPreRestore: 2,
          autoMinIntervalMs: 5 * 60_000,
          hourlyBucketMs: 60 * 60_000,
          dailyBucketMs: 24 * 60 * 60_000
        }
      })

      let state = createWorldState({
        worldId: "w_retention_1",
        name: "Retention Lab",
        seed: "MARS-RET",
        ownerActorId: "host",
        ownerName: "Host",
        inviteCode: "RET123",
        nowMs
      })
      const baseSnap = toWorldSnapshot(state)
      await db.upsertWorld(baseSnap)

      // Preserve pre-migration and pre-restore safety snapshots early
      const preMig = await service.createBackup(baseSnap, "pre_migration", nowMs)
      const preRes = await service.createBackup(baseSnap, "pre_restore", nowMs + 1)

      // Advance across 6 days (creating daily + hourly backups each day)
      for (let day = 0; day < 6; day++) {
        nowMs = Date.UTC(2026, 6, 1 + day, 1, 0, 0)
        const placed = applyWorldCommand(state, {
          kind: "PlacePiece",
          commandId: `day_${day}`,
          actorId: "host",
          actorName: "Host",
          wallTimeMs: nowMs,
          pieceId: `day-piece-${day}`,
          pieceKind: "solar_panel",
          x: day * 2,
          z: 0
        })
        state = placed.state
        await service.maybeCreateRollingBackups(toWorldSnapshot(state), nowMs)
      }

      // Advance across 6 distinct hours on day 6
      for (let hr = 2; hr <= 7; hr++) {
        nowMs = Date.UTC(2026, 6, 6, hr, 0, 0)
        const placed = applyWorldCommand(state, {
          kind: "PlacePiece",
          commandId: `hr_${hr}`,
          actorId: "host",
          actorName: "Host",
          wallTimeMs: nowMs,
          pieceId: `hr-piece-${hr}`,
          pieceKind: "hab_wall",
          x: hr * 2,
          z: 4
        })
        state = placed.state
        await service.maybeCreateRollingBackups(toWorldSnapshot(state), nowMs)
      }

      // Create 5 auto snapshots spaced 10 minutes apart within hour 7
      for (let m = 1; m <= 5; m++) {
        nowMs = Date.UTC(2026, 6, 6, 7, m * 10, 0)
        const placed = applyWorldCommand(state, {
          kind: "PlacePiece",
          commandId: `auto_${m}`,
          actorId: "host",
          actorName: "Host",
          wallTimeMs: nowMs,
          pieceId: `auto-piece-${m}`,
          pieceKind: "beacon",
          x: m * 2,
          z: 8
        })
        state = placed.state
        await service.maybeCreateRollingBackups(toWorldSnapshot(state), nowMs)
      }

      const remaining = await service.listBackupRecords("w_retention_1", 200)
      const byReason = (reason: string) => remaining.filter((b) => b.reason === reason)

      expect(byReason("auto")).toHaveLength(3)
      expect(byReason("hourly")).toHaveLength(4)
      expect(byReason("daily")).toHaveLength(3)
      expect(byReason("pre_migration").some((b) => b.backupId === preMig.backupId)).toBe(true)
      expect(byReason("pre_restore").some((b) => b.backupId === preRes.backupId)).toBe(true)

      // Pruned backups should also have been deleted from disk blob store
      const backupDir = path.join(unitDir, "worlds/w_retention_1/backups")
      const filesOnDisk = fs.readdirSync(backupDir)
      expect(filesOnDisk).toHaveLength(remaining.length)

      // Pure selector returns empty when already pruned
      expect(selectBackupsToPrune(remaining, service.policy)).toHaveLength(0)
    } finally {
      fs.rmSync(unitDir, { recursive: true, force: true })
    }
  })

  it("serves GET/POST /backups and POST /restore with pre_restore safety snapshot, audit log, 403 for non-owners, live WS sync, and cloneAsNewWorld", async () => {
    const createRes = await fetch(`${srv.url}/api/worlds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Backup Frontier",
        seed: "MARS-BK",
        ownerActorId: "owner_1",
        ownerName: "Owner",
        starterTemplateId: "mars-42-frontier"
      })
    })
    expect(createRes.status).toBe(200)
    const created = (await createRes.json()) as {
      worldId: string
      inviteCode: string
      snapshot: WorldSnapshot
    }

    // Connect owner over WebSocket and place piece A
    const wsUrl = srv.url.replace("http://", "ws://") + `/ws/${created.worldId}`
    const ownerWs = new WebSocket(wsUrl)
    await new Promise<void>((r) => ownerWs.once("open", () => r()))
    const welcomeP = waitForMessage(ownerWs, (m) => m.type === "Welcome")
    ownerWs.send(
      JSON.stringify({
        type: "Hello",
        worldId: created.worldId,
        actorId: "owner_1",
        displayName: "Owner",
        pubKey: "ed25519:owner_1"
      })
    )
    await welcomeP

    const ackAP = waitForMessage(ownerWs, (m) => m.type === "CommandResult" && m.commandId === "place_a")
    ownerWs.send(
      JSON.stringify({
        type: "Command",
        command: {
          kind: "PlacePiece",
          commandId: "place_a",
          actorId: "owner_1",
          actorName: "Owner",
          wallTimeMs: clockMs,
          pieceId: "piece-keep-a",
          pieceKind: "solar_panel",
          x: 4,
          z: 2
        }
      })
    )
    await ackAP

    // Trigger explicit manual backup at state with piece-keep-a
    clockMs += 10_000
    const manualRes = await fetch(`${srv.url}/api/worlds/${created.worldId}/backups`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reason: "manual",
        actorId: "owner_1",
        actorName: "Owner"
      })
    })
    expect(manualRes.status).toBe(200)
    const manualBody = (await manualRes.json()) as { ok: boolean; backup: WorldBackupSummary }
    expect(manualBody.ok).toBe(true)
    expect(manualBody.backup.reason).toBe("manual")
    expect(manualBody.backup.checksum).toMatch(/^[a-f0-9]{64}$/)
    expect(manualBody.backup.sizeBytes).toBeGreaterThan(100)

    // Place piece B after the backup
    clockMs += 10_000
    const ackBP = waitForMessage(ownerWs, (m) => m.type === "CommandResult" && m.commandId === "place_b")
    ownerWs.send(
      JSON.stringify({
        type: "Command",
        command: {
          kind: "PlacePiece",
          commandId: "place_b",
          actorId: "owner_1",
          actorName: "Owner",
          wallTimeMs: clockMs,
          pieceId: "piece-after-b",
          pieceKind: "hab_wall",
          x: 8,
          z: 2
        }
      })
    )
    await ackBP

    // Verify GET /api/worlds/:id/backups lists backups with full metadata
    const listRes = await fetch(`${srv.url}/api/worlds/${created.worldId}/backups`)
    expect(listRes.status).toBe(200)
    const listBody = (await listRes.json()) as {
      worldId: string
      backups: ReadonlyArray<WorldBackupSummary>
    }
    expect(listBody.worldId).toBe(created.worldId)
    const targetBackup = listBody.backups.find((b) => b.backupId === manualBody.backup.backupId)
    expect(targetBackup).toBeDefined()
    expect(targetBackup?.pieceCount).toBeGreaterThanOrEqual(3)
    expect(targetBackup?.chestCount).toBeGreaterThanOrEqual(1)

    // Non-owner must be rejected with 403 on restore
    const forbiddenRes = await fetch(`${srv.url}/api/worlds/${created.worldId}/restore`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        backupId: manualBody.backup.backupId,
        actorId: "random_guest",
        actorName: "Guest"
      })
    })
    expect(forbiddenRes.status).toBe(403)

    // Owner restores to manual backup -> receives live WS SnapshotSync
    clockMs += 10_000
    const syncP = waitForMessage(
      ownerWs,
      (m) => m.type === "SnapshotSync" && (m.notice ?? "").includes("restored backup")
    )
    const restoreRes = await fetch(`${srv.url}/api/worlds/${created.worldId}/restore`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        backupId: manualBody.backup.backupId,
        actorId: "owner_1",
        actorName: "Owner"
      })
    })
    expect(restoreRes.status).toBe(200)
    const restoreBody = (await restoreRes.json()) as {
      ok: boolean
      cloned: boolean
      safetyBackup: WorldBackupSummary
      restoredBackup: WorldBackupSummary
      snapshot: WorldSnapshot
    }
    expect(restoreBody.ok).toBe(true)
    expect(restoreBody.cloned).toBe(false)
    expect(restoreBody.safetyBackup.reason).toBe("pre_restore")
    expect(restoreBody.snapshot.pieces.some((p) => p.id === "piece-keep-a")).toBe(true)
    expect(restoreBody.snapshot.pieces.some((p) => p.id === "piece-after-b")).toBe(false)

    // Connected client received SnapshotSync with reverted state
    const syncMsg = (await syncP) as Extract<ServerWireMessage, { type: "SnapshotSync" }>
    expect(syncMsg.snapshot.pieces.some((p) => p.id === "piece-keep-a")).toBe(true)
    expect(syncMsg.snapshot.pieces.some((p) => p.id === "piece-after-b")).toBe(false)

    // Audit log records RestoreBackup entry
    const auditRes = await fetch(`${srv.url}/api/worlds/${created.worldId}/audit`)
    expect(auditRes.status).toBe(200)
    const auditBody = (await auditRes.json()) as { entries: ReadonlyArray<AuditEntry> }
    const restoreAudit = auditBody.entries.find((e) => e.action === "RestoreBackup")
    expect(restoreAudit).toBeDefined()
    expect(restoreAudit?.targetId).toBe(manualBody.backup.backupId)

    // Clone the pre_restore safety backup into an independent new world (which has piece-after-b!)
    clockMs += 10_000
    const cloneRes = await fetch(`${srv.url}/api/worlds/${created.worldId}/restore`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        backupId: restoreBody.safetyBackup.backupId,
        actorId: "owner_1",
        actorName: "Owner",
        cloneAsNewWorld: true,
        cloneName: "Recovered Branch"
      })
    })
    expect(cloneRes.status).toBe(200)
    const cloneBody = (await cloneRes.json()) as {
      ok: boolean
      cloned: boolean
      worldId: string
      inviteCode: string
      snapshot: WorldSnapshot
    }
    expect(cloneBody.ok).toBe(true)
    expect(cloneBody.cloned).toBe(true)
    expect(cloneBody.worldId).not.toBe(created.worldId)
    expect(cloneBody.inviteCode).not.toBe(created.inviteCode)
    expect(cloneBody.snapshot.manifest.name).toBe("Recovered Branch")
    expect(cloneBody.snapshot.manifest.remixedFrom).toBe(created.worldId)
    expect(cloneBody.snapshot.pieces.some((p) => p.id === "piece-after-b")).toBe(true)

    // Source world remains untouched at restored state (no piece-after-b)
    const sourceWorldRes = await fetch(`${srv.url}/api/worlds/${created.worldId}`)
    const sourceWorld = (await sourceWorldRes.json()) as { snapshot: WorldSnapshot }
    expect(sourceWorld.snapshot.pieces.some((p) => p.id === "piece-after-b")).toBe(false)

    ownerWs.close()
  })

  it("captures a pre_migration safety backup when publishing a legacy v1 world snapshot", async () => {
    const legacyV1Snapshot = {
      manifest: {
        worldId: "w_legacy_v1_bk",
        name: "Legacy V1 World",
        seed: "MARS-LEGACY",
        generatorVersion: 1,
        schemaVersion: 1,
        worldRev: 3,
        modPackId: "vanilla-mars",
        accessState: "open",
        nightMode: false,
        autoOwnership: true,
        triggersPaused: false,
        ownerActorId: "host_v1",
        ownerName: "HostV1",
        inviteCode: "LEG123",
        createdAtMs: clockMs - 10000,
        updatedAtMs: clockMs - 5000
      },
      tick: 12,
      nextAuditSeq: 1,
      pieces: [],
      chests: [],
      members: [
        {
          actorId: "host_v1",
          displayName: "HostV1",
          pubKey: "ed25519:host_v1",
          role: "owner",
          joinedAtMs: clockMs - 10000
        }
      ],
      bans: [],
      claims: [],
      auditLog: [],
      players: [],
      streamChat: []
    }

    const res = await fetch(`${srv.url}/api/worlds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ snapshot: legacyV1Snapshot })
    })
    expect(res.status).toBe(200)

    const listRes = await fetch(`${srv.url}/api/worlds/w_legacy_v1_bk/backups`)
    expect(listRes.status).toBe(200)
    const body = (await listRes.json()) as { backups: ReadonlyArray<WorldBackupSummary> }
    expect(body.backups.some((b) => b.reason === "pre_migration")).toBe(true)
  })

  it("persists worlds across reinstall via Node filesystem world storage and syncs offline worlds to cloud backups", async () => {
    const persistentDir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-reinstall-safe-"))
    try {
      // Session 1: write identity and offline world through reinstall-safe filesystem bridge
      const store1 = await createNodeFilesystemWorldStorage(persistentDir)
      setNativeWorldStorageBridge(store1)

      const identity1 = await getOrCreateGuestIdentity("Trailblazer")
      const offlineState = createWorldState({
        worldId: "w_offline_safe_1",
        name: "Offline Crater Base",
        seed: "MARS-SAFE",
        ownerActorId: identity1.actorId,
        ownerName: identity1.displayName,
        ownerPubKey: identity1.pubKey,
        inviteCode: "SAFE99",
        starterTemplateId: "mars-solar-farm",
        nowMs: clockMs
      })
      const placed = applyWorldCommand(offlineState, {
        kind: "PlacePiece",
        commandId: "off_1",
        actorId: identity1.actorId,
        actorName: identity1.displayName,
        wallTimeMs: clockMs,
        pieceId: "offline-beacon-1",
        pieceKind: "beacon",
        x: 6,
        z: 6
      })
      const savedSnap = toWorldSnapshot(placed.state)
      await saveWorldLocal(savedSnap)

      // Simulate app uninstall/reinstall: drop bridge instance and instantiate fresh store pointing at same dir
      setNativeWorldStorageBridge(null)
      const store2 = await createNodeFilesystemWorldStorage(persistentDir)
      setNativeWorldStorageBridge(store2)

      const restoredIdentity = await getOrCreateGuestIdentity()
      expect(restoredIdentity.actorId).toBe(identity1.actorId)
      expect(restoredIdentity.displayName).toBe("Trailblazer")

      const loaded = await loadWorldLocal("w_offline_safe_1")
      expect(loaded).not.toBeNull()
      expect(loaded?.manifest.name).toBe("Offline Crater Base")
      expect(loaded?.pieces.some((p) => p.id === "offline-beacon-1")).toBe(true)

      const lastLoaded = await loadLastLocalWorld()
      expect(lastLoaded?.manifest.worldId).toBe("w_offline_safe_1")

      const listed = await listLocalWorlds()
      expect(listed).toHaveLength(1)
      expect(listed[0]?.worldId).toBe("w_offline_safe_1")

      // Offline sync returns gracefully when offline
      const skipped = await syncOfflineWorldBackup(savedSnap, {
        apiBaseUrl: srv.url,
        isOnline: false
      })
      expect(skipped.ok).toBe(false)
      expect(skipped.reason).toBe("offline")

      // When connectivity returns, syncOfflineWorldBackup uploads the offline world & creates offline_sync backup
      const synced = await syncOfflineWorldBackup(savedSnap, {
        apiBaseUrl: srv.url,
        isOnline: true
      })
      expect(synced.ok).toBe(true)
      expect(synced.backup?.reason).toBe("offline_sync")

      const serverBackupsRes = await fetch(`${srv.url}/api/worlds/w_offline_safe_1/backups`)
      expect(serverBackupsRes.status).toBe(200)
      const serverBackups = (await serverBackupsRes.json()) as {
        backups: ReadonlyArray<WorldBackupSummary>
      }
      expect(serverBackups.backups.some((b) => b.reason === "offline_sync")).toBe(true)

      // Persistent storage probe handles Node environment safely without throwing
      const status = await getStoragePersistenceStatus()
      expect(status.supported).toBe(false)
      expect(status.persisted).toBe(false)
      const reqStatus = await requestPersistentStorage()
      expect(reqStatus.persisted).toBe(false)
    } finally {
      setNativeWorldStorageBridge(null)
      fs.rmSync(persistentDir, { recursive: true, force: true })
    }
  })
})
