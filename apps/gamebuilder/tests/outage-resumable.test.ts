import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import WebSocket from "ws"
import { Schema } from "effect"
import {
  OfflineDeltaQueueEntrySchema,
  ReconciliationConflictSchema,
  ReconciliationResultSchema,
  applyWorldCommand,
  createWorldState,
  decodeE3dWorldZip,
  encodeE3dWorldZip,
  reconcileOfflineQueue,
  toWorldSnapshot,
  type ServerWireMessage,
  type WorldCommand,
  type WorldSnapshot
} from "@openagentsinc/worlds"
import { createGameBuilderServer, type GameBuilderServerHandle } from "../src/server/index.ts"
import {
  OutageSyncController,
  downloadWorldZipResumable,
  sha256HexBytes,
  uploadWorldZipResumable
} from "../src/web/resumable-client.ts"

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

describe("Offline-outage edit reconciliation & resumable large-world transfers (#14481)", () => {
  let srv: GameBuilderServerHandle
  let tmpGcsDir: string

  beforeAll(async () => {
    tmpGcsDir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-outage-resumable-"))
    srv = await createGameBuilderServer({
      port: 0,
      host: "127.0.0.1",
      gcsLocalDir: tmpGcsDir,
      idleFlushMs: 60_000,
      lanDiscovery: false
    })
  })

  afterAll(async () => {
    await srv.close()
    fs.rmSync(tmpGcsDir, { recursive: true, force: true })
  })

  it("reconciles pure offline queues deterministically and detects colliding piece/chest/claim edits", () => {
    const base = createWorldState({
      worldId: "w_pure_reconcile",
      name: "Mars Outpost",
      seed: "MARS-42",
      ownerActorId: "host",
      ownerName: "Host",
      inviteCode: "MARS42",
      starterTemplateId: "mars-solar-farm",
      nowMs: 1_700_000_000_000
    })

    // Host places a shared wall that both actors see at baseRev
    const withShared = applyWorldCommand(base, {
      kind: "PlacePiece",
      commandId: "cmd_shared_wall",
      actorId: "guest",
      actorName: "BuilderB",
      wallTimeMs: 1_700_000_001_000,
      pieceId: "shared_wall_1",
      pieceKind: "hab_wall",
      x: 5,
      z: 5
    })
    expect(withShared.ok).toBe(true)
    const baseRev = withShared.state.manifest.worldRev

    // While BuilderB is offline, Host builds elsewhere (non-conflicting)
    const serverNonConflict = applyWorldCommand(withShared.state, {
      kind: "PlacePiece",
      commandId: "cmd_host_remote",
      actorId: "host",
      actorName: "Host",
      wallTimeMs: 1_700_000_002_000,
      pieceId: "host_tower_1",
      pieceKind: "beacon",
      x: -8,
      z: -8
    })
    expect(serverNonConflict.ok).toBe(true)

    const offlineNonConflict: ReadonlyArray<WorldCommand> = [
      {
        kind: "PlacePiece",
        commandId: "cmd_off_1",
        actorId: "guest",
        actorName: "BuilderB",
        wallTimeMs: 1_700_000_003_000,
        pieceId: "off_solar_1",
        pieceKind: "solar_panel",
        x: 9,
        z: 9
      },
      {
        kind: "ChestPut",
        commandId: "cmd_off_2",
        actorId: "guest",
        actorName: "BuilderB",
        wallTimeMs: 1_700_000_004_000,
        pieceId: "starter-chest-public",
        itemId: "mars_ore",
        itemName: "Mars Ore",
        qty: 3
      }
    ]

    const merged = reconcileOfflineQueue({
      baseRev,
      serverState: serverNonConflict.state,
      offlineCommands: offlineNonConflict,
      nowMs: 1_700_000_005_000
    })
    expect(Schema.decodeUnknownSync(ReconciliationResultSchema)(merged).status).toBe("merged")
    expect(merged.appliedCommandIds).toEqual(["cmd_off_1", "cmd_off_2"])
    expect(merged.conflicts).toEqual([])
    expect(merged.forkedCopySnapshot).toBeUndefined()
    expect(merged.mergedState.pieces.some((p) => p.id === "host_tower_1")).toBe(true)
    expect(merged.mergedState.pieces.some((p) => p.id === "off_solar_1")).toBe(true)
    const chest = merged.mergedState.chests.find((c) => c.pieceId === "starter-chest-public")
    expect(chest?.items.find((i) => i.itemId === "mars_ore")?.qty).toBe(3)

    // Now simulate colliding edits while BuilderB was offline:
    // 1. Host breaks shared_wall_1
    // 2. Host creates a protected claim around (12, 12)
    // 3. Host locks starter-chest-public
    let serverConflict = applyWorldCommand(serverNonConflict.state, {
      kind: "BreakPiece",
      commandId: "cmd_host_break_shared",
      actorId: "host",
      actorName: "Host",
      wallTimeMs: 1_700_000_006_000,
      pieceId: "shared_wall_1"
    }).state
    serverConflict = applyWorldCommand(serverConflict, {
      kind: "CreateClaim",
      commandId: "cmd_host_claim",
      actorId: "host",
      actorName: "Host",
      wallTimeMs: 1_700_000_007_000,
      claimId: "claim_host_zone",
      label: "Host Sanctuary",
      x0: 10,
      y0: -10,
      z0: 10,
      x1: 15,
      y1: 20,
      z1: 15,
      noBreak: true,
      noPlace: true,
      noChestLoot: true,
      allowedActors: []
    }).state
    serverConflict = applyWorldCommand(serverConflict, {
      kind: "ChestToggleLock",
      commandId: "cmd_host_lock_chest",
      actorId: "host",
      actorName: "Host",
      wallTimeMs: 1_700_000_008_000,
      pieceId: "starter-chest-public",
      locked: true
    }).state

    const queueEntries = [
      Schema.decodeUnknownSync(OfflineDeltaQueueEntrySchema)({
        seq: 1,
        worldId: "w_pure_reconcile",
        baseRev,
        queuedAtMs: 1_700_000_009_000,
        command: {
          kind: "BreakPiece",
          commandId: "cmd_off_break_shared",
          actorId: "guest",
          actorName: "BuilderB",
          wallTimeMs: 1_700_000_009_000,
          pieceId: "shared_wall_1"
        }
      }),
      Schema.decodeUnknownSync(OfflineDeltaQueueEntrySchema)({
        seq: 2,
        worldId: "w_pure_reconcile",
        baseRev,
        queuedAtMs: 1_700_000_010_000,
        command: {
          kind: "PlacePiece",
          commandId: "cmd_off_claimed_build",
          actorId: "guest",
          actorName: "BuilderB",
          wallTimeMs: 1_700_000_010_000,
          pieceId: "off_in_claim_1",
          pieceKind: "hab_wall",
          x: 12,
          z: 12
        }
      }),
      Schema.decodeUnknownSync(OfflineDeltaQueueEntrySchema)({
        seq: 3,
        worldId: "w_pure_reconcile",
        baseRev,
        queuedAtMs: 1_700_000_011_000,
        command: {
          kind: "ChestTake",
          commandId: "cmd_off_take_locked",
          actorId: "guest",
          actorName: "BuilderB",
          wallTimeMs: 1_700_000_011_000,
          pieceId: "starter-chest-public",
          itemId: "battery_cell",
          qty: 2
        }
      }),
      Schema.decodeUnknownSync(OfflineDeltaQueueEntrySchema)({
        seq: 4,
        worldId: "w_pure_reconcile",
        baseRev,
        queuedAtMs: 1_700_000_012_000,
        command: {
          kind: "PlacePiece",
          commandId: "cmd_off_safe_beacon",
          actorId: "guest",
          actorName: "BuilderB",
          wallTimeMs: 1_700_000_012_000,
          pieceId: "off_safe_beacon",
          pieceKind: "beacon",
          x: -14,
          z: 14
        }
      })
    ]

    const conflicted = reconcileOfflineQueue({
      baseRev,
      serverState: serverConflict,
      offlineCommands: queueEntries,
      nowMs: 1_700_000_015_000
    })
    expect(Schema.decodeUnknownSync(ReconciliationResultSchema)(conflicted).status).toBe("conflicts")
    expect(conflicted.conflicts.map((c) => Schema.decodeUnknownSync(ReconciliationConflictSchema)(c).kind)).toEqual([
      "piece_broken",
      "claim_blocked",
      "chest_locked"
    ])
    expect(conflicted.conflicts[0]!.otherActorName).toBe("Host")
    expect(conflicted.appliedCommandIds).toEqual(["cmd_off_safe_beacon"])

    // Lossless forked world copy preserves 100% of offline player's edits with remixedFrom
    const fork = conflicted.forkedCopySnapshot!
    expect(fork).toBeDefined()
    expect(fork.manifest.remixedFrom).toBe("w_pure_reconcile")
    expect(fork.manifest.ownerActorId).toBe("guest")
    expect(fork.pieces.some((p) => p.id === "off_in_claim_1")).toBe(true)
    expect(fork.pieces.some((p) => p.id === "off_safe_beacon")).toBe(true)
    expect(fork.pieces.some((p) => p.id === "shared_wall_1")).toBe(false)
    const forkChest = fork.chests.find((c) => c.pieceId === "starter-chest-public")
    expect(forkChest?.items.find((i) => i.itemId === "battery_cell")?.qty).toBe(4)
  })

  it("merges offline builds & chest edits seamlessly upon reconnect and broadcasts SnapshotSync", async () => {
    const createRes = await fetch(`${srv.url}/api/worlds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Outage Sync Basin",
        seed: "MARS-SYNC",
        ownerActorId: "host_sync",
        ownerName: "HostSync",
        starterTemplateId: "mars-solar-farm"
      })
    })
    expect(createRes.status).toBe(200)
    const created = (await createRes.json()) as { worldId: string; snapshot: WorldSnapshot }
    const baseRev = created.snapshot.manifest.worldRev

    // Host connects via WebSocket to verify live SnapshotSync broadcast upon BuilderB's reconnect
    const wsUrl = srv.url.replace("http://", "ws://") + `/ws/${created.worldId}`
    const hostWs = new WebSocket(wsUrl)
    await new Promise<void>((r) => hostWs.once("open", () => r()))
    const welcomeP = waitForMessage(hostWs, (m) => m.type === "Welcome")
    hostWs.send(
      JSON.stringify({
        type: "Hello",
        worldId: created.worldId,
        actorId: "host_sync",
        displayName: "HostSync",
        pubKey: "ed25519:host_sync"
      })
    )
    await welcomeP

    // Host places a piece online while BuilderB is offline
    const hostPlaceDone = waitForMessage(
      hostWs,
      (m) => m.type === "SnapshotSync" && m.snapshot.pieces.some((p) => p.id === "online_host_pad")
    )
    hostWs.send(
      JSON.stringify({
        type: "Command",
        command: {
          kind: "PlacePiece",
          commandId: "cmd_online_host_pad",
          actorId: "host_sync",
          actorName: "HostSync",
          wallTimeMs: Date.now(),
          pieceId: "online_host_pad",
          pieceKind: "rover_pad",
          x: -9,
          z: -9
        }
      })
    )
    await hostPlaceDone

    // BuilderB experiences outage, queues offline builds & chest edits locally
    const outageCtrl = new OutageSyncController()
    await outageCtrl.recordOfflineCommand(created.worldId, baseRev, {
      kind: "PlacePiece",
      commandId: "cmd_b_wall",
      actorId: "builder_b",
      actorName: "BuilderB",
      wallTimeMs: Date.now(),
      pieceId: "b_outage_wall",
      pieceKind: "hab_wall",
      x: 11,
      z: 6
    })
    await outageCtrl.recordOfflineCommand(created.worldId, baseRev, {
      kind: "ChestPut",
      commandId: "cmd_b_chest",
      actorId: "builder_b",
      actorName: "BuilderB",
      wallTimeMs: Date.now() + 10,
      pieceId: "starter-chest-public",
      itemId: "solar_shard",
      itemName: "Solar Shard",
      qty: 5
    })
    expect(await outageCtrl.queue.count(created.worldId)).toBe(2)

    // Server returns -> BuilderB reconnects and reconciles automatically
    const broadcastP = waitForMessage(
      hostWs,
      (m) => m.type === "SnapshotSync" && m.snapshot.pieces.some((p) => p.id === "b_outage_wall")
    )
    const syncRes = await outageCtrl.reconcileOnReconnect({
      origin: srv.url,
      worldId: created.worldId,
      actorId: "builder_b",
      actorName: "BuilderB"
    })

    expect(syncRes.status).toBe("merged")
    if (syncRes.status === "merged") {
      expect(syncRes.appliedCommandIds).toEqual(["cmd_b_wall", "cmd_b_chest"])
      expect(syncRes.snapshot.pieces.some((p) => p.id === "online_host_pad")).toBe(true)
      expect(syncRes.snapshot.pieces.some((p) => p.id === "b_outage_wall")).toBe(true)
      const chest = syncRes.snapshot.chests.find((c) => c.pieceId === "starter-chest-public")
      expect(chest?.items.find((i) => i.itemId === "solar_shard")?.qty).toBe(9)
    }
    expect(await outageCtrl.queue.count(created.worldId)).toBe(0)

    const broadcastMsg = (await broadcastP) as Extract<ServerWireMessage, { type: "SnapshotSync" }>
    expect(broadcastMsg.snapshot.pieces.some((p) => p.id === "b_outage_wall")).toBe(true)
    hostWs.close()
  })

  it("returns conflicts + creates lossless forked cloud copy preserving all offline work on collision", async () => {
    const createRes = await fetch(`${srv.url}/api/worlds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Conflict Fork Basin",
        seed: "MARS-FORK",
        ownerActorId: "host_fork",
        ownerName: "HostFork",
        starterTemplateId: "mars-solar-farm"
      })
    })
    const created = (await createRes.json()) as { worldId: string; snapshot: WorldSnapshot }
    const baseRev = created.snapshot.manifest.worldRev

    // Host breaks starter-beacon-1 while BuilderC is offline
    await srv.manager.handleClientCommand(created.worldId, null, {
      kind: "BreakPiece",
      commandId: "cmd_host_break_beacon",
      actorId: "host_fork",
      actorName: "HostFork",
      wallTimeMs: Date.now(),
      pieceId: "starter-beacon-1"
    })

    // BuilderC went offline at baseRev and tries to break starter-beacon-1 + place offline builds
    const outageCtrl = new OutageSyncController()
    await outageCtrl.recordOfflineCommand(created.worldId, baseRev, {
      kind: "BreakPiece",
      commandId: "cmd_c_break_beacon",
      actorId: "builder_c",
      actorName: "BuilderC",
      wallTimeMs: Date.now() + 20,
      pieceId: "starter-beacon-1"
    })
    await outageCtrl.recordOfflineCommand(created.worldId, baseRev, {
      kind: "PlacePiece",
      commandId: "cmd_c_place_hub",
      actorId: "builder_c",
      actorName: "BuilderC",
      wallTimeMs: Date.now() + 30,
      pieceId: "c_offline_hub",
      pieceKind: "solar_panel",
      x: 14,
      z: -4
    })

    // First attempt with default merge strategy reports conflict without clobbering server world
    const firstAttempt = await outageCtrl.reconcileOnReconnect({
      origin: srv.url,
      worldId: created.worldId,
      actorId: "builder_c",
      actorName: "BuilderC"
    })
    expect(firstAttempt.status).toBe("conflicts")
    if (firstAttempt.status === "conflicts") {
      expect(firstAttempt.conflict.conflicts).toHaveLength(1)
      expect(firstAttempt.conflict.conflicts[0]!.kind).toBe("piece_broken")
      expect(firstAttempt.conflict.conflicts[0]!.otherActorName).toBe("HostFork")
      expect(firstAttempt.conflict.forkedCopySnapshot?.manifest.remixedFrom).toBe(created.worldId)
    }

    // Original world remains uncorrupted (does not contain c_offline_hub yet)
    const origSnap = await srv.manager.getWorldSnapshot(created.worldId)
    expect(origSnap?.pieces.some((p) => p.id === "c_offline_hub")).toBe(false)

    // Resolve by forking as a separate cloud world copy
    const resolved = await outageCtrl.resolveConflict("fork_copy", {
      origin: srv.url,
      actorId: "builder_c",
      actorName: "BuilderC"
    })
    expect(resolved.action).toBe("fork_copy")
    if (resolved.action === "fork_copy") {
      expect(resolved.worldId).not.toBe(created.worldId)
      expect(resolved.inviteCode).toHaveLength(6)
      expect(resolved.snapshot.manifest.remixedFrom).toBe(created.worldId)
      expect(resolved.snapshot.pieces.some((p) => p.id === "c_offline_hub")).toBe(true)

      // Verify forked copy is live and retrievable from the server
      const forkGet = await fetch(`${srv.url}/api/worlds/${encodeURIComponent(resolved.worldId)}`)
      expect(forkGet.status).toBe(200)
      const forkBody = (await forkGet.json()) as { snapshot: WorldSnapshot }
      expect(forkBody.snapshot.manifest.remixedFrom).toBe(created.worldId)
      expect(forkBody.snapshot.pieces.some((p) => p.id === "c_offline_hub")).toBe(true)
    }
    expect(await outageCtrl.queue.count(created.worldId)).toBe(0)
  })

  it("resumes interrupted multi-chunk upload from last verified chunk, verifies SHA-256, and rejects corruption", async () => {
    // Build a multi-piece world archive large enough to span several chunks
    let state = createWorldState({
      worldId: "w_upload_target",
      name: "Large Upload Outpost",
      seed: "MARS-UPLOAD",
      ownerActorId: "uploader",
      ownerName: "Uploader",
      inviteCode: "UPL123",
      starterTemplateId: "mars-solar-farm",
      nowMs: 1_700_000_000_000
    })
    for (let i = 0; i < 18; i++) {
      state = applyWorldCommand(state, {
        kind: "PlacePiece",
        commandId: `cmd_bulk_${i}`,
        actorId: "uploader",
        actorName: "Uploader",
        wallTimeMs: 1_700_000_000_000 + i * 100,
        pieceId: `bulk_wall_${i}`,
        pieceKind: i % 2 === 0 ? "hab_wall" : "solar_panel",
        x: i * 2,
        z: (i % 5) * 2
      }).state
    }
    const zipBytes = encodeE3dWorldZip(toWorldSnapshot(state))
    const expectedSha256 = await sha256HexBytes(zipBytes)
    const chunkSize = 1024
    const totalChunks = Math.ceil(zipBytes.byteLength / chunkSize)
    expect(totalChunks).toBeGreaterThanOrEqual(4)

    // 1. Initiate upload session
    const initRes = await fetch(`${srv.url}/api/transfers/uploads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        worldId: "w_upload_target",
        fileName: "large-outpost.e3dworld.zip",
        totalBytes: zipBytes.byteLength,
        chunkSize,
        expectedSha256,
        ownerActorId: "uploader",
        ownerName: "Uploader"
      })
    })
    expect(initRes.status).toBe(200)
    const init = (await initRes.json()) as {
      uploadId: string
      chunkSize: number
      totalChunks: number
      receivedChunks: number[]
    }
    expect(init.totalChunks).toBe(totalChunks)
    expect(init.receivedChunks).toEqual([])

    // 2. Upload only first 2 chunks, then simulate interruption
    for (let idx = 0; idx < 2; idx++) {
      const slice = zipBytes.subarray(idx * chunkSize, Math.min((idx + 1) * chunkSize, zipBytes.byteLength))
      const chunkSha = await sha256HexBytes(slice)
      const putRes = await fetch(`${srv.url}/api/transfers/uploads/${init.uploadId}/chunks/${idx}`, {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream", "X-Chunk-Sha256": chunkSha },
        body: slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength) as ArrayBuffer
      })
      expect(putRes.status).toBe(200)
    }

    // 3. Reject a corrupted per-chunk SHA-256 header
    const chunk2 = zipBytes.subarray(2 * chunkSize, Math.min(3 * chunkSize, zipBytes.byteLength))
    const badChunkRes = await fetch(`${srv.url}/api/transfers/uploads/${init.uploadId}/chunks/2`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Chunk-Sha256": "0".repeat(64)
      },
      body: chunk2.buffer.slice(chunk2.byteOffset, chunk2.byteOffset + chunk2.byteLength) as ArrayBuffer
    })
    expect(badChunkRes.status).toBe(400)

    // 4. Query status -> confirms exact receivedChunks and missingChunks
    const statusRes = await fetch(`${srv.url}/api/transfers/uploads/${init.uploadId}`)
    expect(statusRes.status).toBe(200)
    const status = (await statusRes.json()) as {
      uploadId: string
      receivedChunks: number[]
      missingChunks: number[]
      status: string
    }
    expect(status.receivedChunks).toEqual([0, 1])
    expect(status.missingChunks).toEqual(Array.from({ length: totalChunks - 2 }, (_, i) => i + 2))
    expect(status.status).toBe("uploading")

    // 5. Resume via uploadWorldZipResumable with a simulated transient 503 on chunk 2
    let transientTriggered = false
    const flakyFetch: typeof fetch = async (input, reqInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (!transientTriggered && url.endsWith("/chunks/2") && reqInit?.method === "PUT") {
        transientTriggered = true
        return new Response(JSON.stringify({ error: "Simulated transient 503" }), { status: 503 })
      }
      return fetch(input, reqInit)
    }

    const resumed = await uploadWorldZipResumable({
      origin: srv.url,
      resumeUploadId: init.uploadId,
      worldId: "w_upload_target",
      bytes: zipBytes,
      chunkSize,
      retryDelayMs: 5,
      fetchImpl: flakyFetch
    })
    expect(transientTriggered).toBe(true)
    expect(resumed.ok).toBe(true)
    expect(resumed.worldId).toBe("w_upload_target")
    expect(resumed.sha256).toBe(expectedSha256)
    expect(resumed.skippedChunks).toEqual([0, 1])
    expect(resumed.uploadedChunks).toEqual(Array.from({ length: totalChunks - 2 }, (_, i) => i + 2))
    expect(resumed.snapshot.pieces.some((p) => p.id === "bulk_wall_17")).toBe(true)

    // Verify imported world is live on the server
    const liveGet = await fetch(`${srv.url}/api/worlds/w_upload_target`)
    expect(liveGet.status).toBe(200)
    const liveBody = (await liveGet.json()) as { snapshot: WorldSnapshot }
    expect(liveBody.snapshot.pieces.some((p) => p.id === "bulk_wall_17")).toBe(true)

    // 6. Verify full-archive SHA-256 mismatch is rejected on /complete
    const badInitRes = await fetch(`${srv.url}/api/transfers/uploads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: "corrupted.e3dworld.zip",
        totalBytes: zipBytes.byteLength,
        chunkSize: zipBytes.byteLength,
        expectedSha256: "f".repeat(64)
      })
    })
    const badInit = (await badInitRes.json()) as { uploadId: string }
    const badPut = await fetch(`${srv.url}/api/transfers/uploads/${badInit.uploadId}/chunks/0`, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength) as ArrayBuffer
    })
    expect(badPut.status).toBe(200)
    const badComplete = await fetch(`${srv.url}/api/transfers/uploads/${badInit.uploadId}/complete`, {
      method: "POST"
    })
    expect(badComplete.status).toBe(422)
    const badCompleteBody = (await badComplete.json()) as { ok: boolean; code: string }
    expect(badCompleteBody.ok).toBe(false)
    expect(badCompleteBody.code).toBe("SHA256_MISMATCH")
  })

  it("resumes interrupted HTTP Range downloads and verifies byte-identical archive against ETag", async () => {
    const createRes = await fetch(`${srv.url}/api/worlds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Range Resume World",
        seed: "MARS-RANGE",
        ownerActorId: "host_range",
        ownerName: "HostRange",
        starterTemplateId: "mars-solar-farm"
      })
    })
    const created = (await createRes.json()) as { worldId: string }

    // Fetch full reference archive + verify Accept-Ranges & ETag headers
    const fullRes = await fetch(`${srv.url}/api/worlds/${created.worldId}/download`)
    expect(fullRes.status).toBe(200)
    expect(fullRes.headers.get("accept-ranges")).toBe("bytes")
    const etag = fullRes.headers.get("etag") ?? ""
    expect(etag).toMatch(/^"sha256:[0-9a-f]{64}"$/)
    const referenceBytes = new Uint8Array(await fullRes.arrayBuffer())
    const expectedSha = crypto.createHash("sha256").update(referenceBytes).digest("hex")
    expect(etag).toBe(`"sha256:${expectedSha}"`)

    // Verify 304 Not Modified when If-None-Match matches ETag
    const notModifiedRes = await fetch(`${srv.url}/api/worlds/${created.worldId}/download`, {
      headers: { "If-None-Match": etag }
    })
    expect(notModifiedRes.status).toBe(304)

    // Verify 416 Range Not Satisfiable on invalid/out-of-bounds range
    const invalidRangeRes = await fetch(`${srv.url}/api/worlds/${created.worldId}/download`, {
      headers: { Range: `bytes=${referenceBytes.byteLength + 100}-` }
    })
    expect(invalidRangeRes.status).toBe(416)

    // Download first half only (simulate interruption mid-transfer)
    const splitAt = Math.floor(referenceBytes.byteLength / 2)
    const firstHalfRes = await fetch(`${srv.url}/api/worlds/${created.worldId}/download`, {
      headers: { Range: `bytes=0-${splitAt - 1}`, "If-Range": etag }
    })
    expect(firstHalfRes.status).toBe(206)
    expect(firstHalfRes.headers.get("content-range")).toBe(
      `bytes 0-${splitAt - 1}/${referenceBytes.byteLength}`
    )
    const firstHalf = new Uint8Array(await firstHalfRes.arrayBuffer())
    expect(firstHalf.byteLength).toBe(splitAt)

    // Resume second half via downloadWorldZipResumable with a transient 503 retry
    let rangeRetryTriggered = false
    const flakyRangeFetch: typeof fetch = async (input, reqInit) => {
      const headers = new Headers(reqInit?.headers)
      if (!rangeRetryTriggered && headers.has("Range")) {
        rangeRetryTriggered = true
        return new Response("transient", { status: 503 })
      }
      return fetch(input, reqInit)
    }

    const resumed = await downloadWorldZipResumable({
      origin: srv.url,
      worldId: created.worldId,
      existingBytes: firstHalf,
      expectedEtag: etag,
      chunkSize: 1024,
      retryDelayMs: 5,
      fetchImpl: flakyRangeFetch
    })

    expect(rangeRetryTriggered).toBe(true)
    expect(resumed.resumedFromBytes).toBe(splitAt)
    expect(resumed.totalBytes).toBe(referenceBytes.byteLength)
    expect(resumed.etag).toBe(etag)
    expect(resumed.sha256).toBe(expectedSha)
    expect(Buffer.compare(Buffer.from(resumed.bytes), Buffer.from(referenceBytes))).toBe(0)

    // Decoded reassembled zip is a valid world snapshot
    const decoded = decodeE3dWorldZip(resumed.bytes)
    expect(decoded.manifest.worldId).toBe(created.worldId)
    expect(decoded.manifest.name).toBe("Range Resume World")
  })
})
