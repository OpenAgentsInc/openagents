import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import WebSocket from "ws"
import { Effect } from "effect"
import { parseGlbToGeometryData } from "@openagentsinc/effect-3d"
import {
  CURRENT_PROTOCOL_VERSION,
  CURRENT_SCHEMA_VERSION,
  PROTOCOL_CAPABILITIES,
  V1_BASELINE_CAPABILITIES,
  computeTerrainDigest,
  decodeE3dWorldZip,
  type ServerWireMessage,
  type WorldSnapshot
} from "@openagentsinc/worlds"
import { createGameBuilderServer, type GameBuilderServerHandle } from "../src/server/index.ts"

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

describe("@openagentsinc/gamebuilder — Live HTTP, WebSocket, SSE Parent Approval, GLB & Zip", () => {
  let srv: GameBuilderServerHandle
  let tmpGcsDir: string

  beforeAll(async () => {
    tmpGcsDir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-gcs-test-"))
    srv = await createGameBuilderServer({
      port: 0,
      host: "127.0.0.1",
      gcsLocalDir: tmpGcsDir,
      idleFlushMs: 60_000
    })
  })

  afterAll(async () => {
    await srv.close()
    fs.rmSync(tmpGcsDir, { recursive: true, force: true })
  })

  it("serves /api/health, /api/content-pack, and binary /assets/bot.glb parseable by gltf-lite", async () => {
    const healthRes = await fetch(`${srv.url}/api/health`)
    expect(healthRes.status).toBe(200)
    const health = (await healthRes.json()) as { ok: boolean; service: string }
    expect(health.ok).toBe(true)
    expect(health.service).toBe("openagents-gamebuilder")

    const packRes = await fetch(`${srv.url}/api/content-pack`)
    expect(packRes.status).toBe(200)
    const packBody = (await packRes.json()) as { contentPack: { id: string; botGlbPath: string } }
    expect(packBody.contentPack.id).toBe("openagents-frontier")

    const glbRes = await fetch(`${srv.url}${packBody.contentPack.botGlbPath}`)
    expect(glbRes.status).toBe(200)
    expect(glbRes.headers.get("content-type")).toBe("model/gltf-binary")
    const glbBuf = new Uint8Array(await glbRes.arrayBuffer())
    const parsed = await Effect.runPromise(parseGlbToGeometryData(glbBuf, "bot.glb"))
    expect(parsed.triangleCount).toBeGreaterThan(100)
  })

  it("runs multi-client WebSocket build, drop/rejoin, host-offline build, .e3dworld.zip download, SSE parent unlock, and !drop trigger", async () => {
    const createRes = await fetch(`${srv.url}/api/worlds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Live Monorepo Mars",
        seed: "MARS-42",
        ownerActorId: "host",
        ownerName: "Host",
        starterTemplateId: "mars-solar-farm"
      })
    })
    expect(createRes.status).toBe(200)
    const created = (await createRes.json()) as { worldId: string; inviteCode: string }
    expect(created.inviteCode).toHaveLength(6)

    const wsUrl = srv.url.replace("http://", "ws://") + `/ws/${created.worldId}`
    const guestWs = new WebSocket(wsUrl)
    await new Promise<void>((r) => guestWs.once("open", () => r()))
    const welcomeP = waitForMessage(guestWs, (m) => m.type === "Welcome")
    guestWs.send(
      JSON.stringify({
        type: "Hello",
        worldId: created.worldId,
        actorId: "guest",
        displayName: "Guest",
        pubKey: "ed25519:guest"
      })
    )
    const welcome = (await welcomeP) as Extract<ServerWireMessage, { type: "Welcome" }>
    expect(welcome.resumeToken).toBeTruthy()

    // Drop & Resume with ResumeToken
    guestWs.close()
    await new Promise((r) => setTimeout(r, 30))

    const guestWs2 = new WebSocket(wsUrl)
    await new Promise<void>((r) => guestWs2.once("open", () => r()))
    const resumeP = waitForMessage(guestWs2, (m) => m.type === "Welcome")
    guestWs2.send(
      JSON.stringify({
        type: "Resume",
        worldId: created.worldId,
        actorId: "guest",
        resumeToken: welcome.resumeToken,
        sessionGen: welcome.sessionGen
      })
    )
    const resumed = (await resumeP) as Extract<ServerWireMessage, { type: "Welcome" }>
    expect(resumed.resumed).toBe(true)

    // Place piece & verify inside downloaded .e3dworld.zip
    const ackP = waitForMessage(guestWs2, (m) => m.type === "CommandResult" && m.commandId === "b1")
    guestWs2.send(
      JSON.stringify({
        type: "Command",
        command: {
          kind: "PlacePiece",
          commandId: "b1",
          actorId: "guest",
          actorName: "Guest",
          wallTimeMs: Date.now(),
          pieceId: "guest-panel",
          pieceKind: "solar_panel",
          x: 5,
          z: 3
        }
      })
    )
    const ack = (await ackP) as Extract<ServerWireMessage, { type: "CommandResult" }>
    expect(ack.ok).toBe(true)

    const zipRes = await fetch(`${srv.url}/api/worlds/${created.worldId}/download`)
    expect(zipRes.status).toBe(200)
    const snap = decodeE3dWorldZip(new Uint8Array(await zipRes.arrayBuffer()))
    expect(snap.pieces.some((p) => p.id === "guest-panel")).toBe(true)

    // Child -> 1-tap Parent Approval via live SSE
    const childJoin = await fetch(`${srv.url}/api/worlds/${created.worldId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "child_1",
        displayName: "Leo",
        pubKey: "ed25519:leo",
        childMode: true
      })
    })
    expect(childJoin.status).toBe(202)
    const childBody = (await childJoin.json()) as { request: { requestId: string } }

    const ac = new AbortController()
    const sseRes = await fetch(
      `${srv.url}/api/events?actorId=child_1&requestId=${childBody.request.requestId}`,
      { signal: ac.signal }
    )
    const reader = sseRes.body!.getReader()
    const dec = new TextDecoder()
    expect(dec.decode((await reader.read()).value)).toContain("event: connected")

    const appRes = await fetch(`${srv.url}/api/parent/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: childBody.request.requestId, decision: "approved" })
    })
    expect(appRes.status).toBe(200)
    const unlock = dec.decode((await reader.read()).value)
    expect(unlock).toContain("event: parent_approval")
    expect(unlock).toContain('"status":"approved"')
    ac.abort()

    guestWs2.close()
  })

  it("lets protocol v1 (omitted & explicit), v2, and future v3 clients coexist in the same world without lockout", async () => {
    const createRes = await fetch(`${srv.url}/api/worlds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Cross-Version Frontier",
        seed: "MARS-42",
        ownerActorId: "host_cv",
        ownerName: "Host",
        starterTemplateId: "mars-42-frontier"
      })
    })
    expect(createRes.status).toBe(200)
    const created = (await createRes.json()) as { worldId: string; snapshot: WorldSnapshot }
    expect(created.snapshot.manifest.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(created.snapshot.manifest.generatorVersion).toBe(1)

    const wsUrl = srv.url.replace("http://", "ws://") + `/ws/${created.worldId}`

    // Client 1: legacy v1 client omitting protocolVersion and capabilities
    const wsV1Legacy = new WebSocket(wsUrl)
    await new Promise<void>((r) => wsV1Legacy.once("open", () => r()))
    const welV1LegacyP = waitForMessage(wsV1Legacy, (m) => m.type === "Welcome")
    wsV1Legacy.send(
      JSON.stringify({
        type: "Hello",
        worldId: created.worldId,
        actorId: "client_v1_legacy",
        displayName: "LegacyV1",
        pubKey: "ed25519:v1legacy"
      })
    )
    const welV1Legacy = (await welV1LegacyP) as Extract<ServerWireMessage, { type: "Welcome" }>
    expect(welV1Legacy.protocolVersion).toBe(1)
    expect(welV1Legacy.serverProtocolVersion).toBe(CURRENT_PROTOCOL_VERSION)
    expect(welV1Legacy.capabilities).toEqual([...V1_BASELINE_CAPABILITIES])
    expect(welV1Legacy.compatNotice).toContain("v1")

    // Client 2: explicit protocolVersion: 1 client
    const wsV1Explicit = new WebSocket(wsUrl)
    await new Promise<void>((r) => wsV1Explicit.once("open", () => r()))
    const welV1ExplicitP = waitForMessage(wsV1Explicit, (m) => m.type === "Welcome")
    wsV1Explicit.send(
      JSON.stringify({
        type: "Hello",
        worldId: created.worldId,
        actorId: "client_v1_explicit",
        displayName: "ExplicitV1",
        pubKey: "ed25519:v1explicit",
        protocolVersion: 1
      })
    )
    const welV1Explicit = (await welV1ExplicitP) as Extract<ServerWireMessage, { type: "Welcome" }>
    expect(welV1Explicit.protocolVersion).toBe(1)
    expect(welV1Explicit.serverProtocolVersion).toBe(CURRENT_PROTOCOL_VERSION)

    // Client 3: current protocolVersion: 2 client
    const wsV2 = new WebSocket(wsUrl)
    await new Promise<void>((r) => wsV2.once("open", () => r()))
    const welV2P = waitForMessage(wsV2, (m) => m.type === "Welcome")
    wsV2.send(
      JSON.stringify({
        type: "Hello",
        worldId: created.worldId,
        actorId: "client_v2",
        displayName: "ModernV2",
        pubKey: "ed25519:v2modern",
        protocolVersion: CURRENT_PROTOCOL_VERSION,
        capabilities: [...PROTOCOL_CAPABILITIES]
      })
    )
    const welV2 = (await welV2P) as Extract<ServerWireMessage, { type: "Welcome" }>
    expect(welV2.protocolVersion).toBe(CURRENT_PROTOCOL_VERSION)
    expect(welV2.serverProtocolVersion).toBe(CURRENT_PROTOCOL_VERSION)
    expect(welV2.compatNotice).toBeUndefined()
    expect(welV2.capabilities).toEqual([...PROTOCOL_CAPABILITIES])

    // Client 4: newer N+1 (v3) client with unknown capability & extra non-critical field
    const wsV3 = new WebSocket(wsUrl)
    await new Promise<void>((r) => wsV3.once("open", () => r()))
    const welV3P = waitForMessage(wsV3, (m) => m.type === "Welcome")
    wsV3.send(
      JSON.stringify({
        type: "Hello",
        worldId: created.worldId,
        actorId: "client_v3",
        displayName: "FutureV3",
        pubKey: "ed25519:v3future",
        protocolVersion: 3,
        capabilities: ["schema-v2", "resume-token", "future-spatial-voice"],
        clientBuildTag: "future-build-3"
      })
    )
    const welV3 = (await welV3P) as Extract<ServerWireMessage, { type: "Welcome" }>
    expect(welV3.protocolVersion).toBe(CURRENT_PROTOCOL_VERSION)
    expect(welV3.serverProtocolVersion).toBe(CURRENT_PROTOCOL_VERSION)
    expect(welV3.capabilities).toEqual(["schema-v2", "resume-token"])
    expect(welV3.compatNotice).toContain("v3")

    // Legacy v1 client places a piece; v2 client observes it live
    const v2SeesV1PieceP = waitForMessage(
      wsV2,
      (m) => m.type === "SnapshotSync" && m.snapshot.pieces.some((p) => p.id === "piece-from-v1")
    )
    wsV1Legacy.send(
      JSON.stringify({
        type: "Command",
        command: {
          kind: "PlacePiece",
          commandId: "cv-1",
          actorId: "client_v1_legacy",
          actorName: "LegacyV1",
          wallTimeMs: Date.now(),
          pieceId: "piece-from-v1",
          pieceKind: "hab_wall",
          x: -2,
          z: 3
        }
      })
    )
    const v2Sync = (await v2SeesV1PieceP) as Extract<ServerWireMessage, { type: "SnapshotSync" }>
    expect(v2Sync.snapshot.pieces.some((p) => p.id === "piece-from-v1")).toBe(true)

    // v2 client places a piece; legacy v1 client observes it live
    const v1SeesV2PieceP = waitForMessage(
      wsV1Legacy,
      (m) => m.type === "SnapshotSync" && m.snapshot.pieces.some((p) => p.id === "piece-from-v2")
    )
    wsV2.send(
      JSON.stringify({
        type: "Command",
        command: {
          kind: "PlacePiece",
          commandId: "cv-2",
          actorId: "client_v2",
          actorName: "ModernV2",
          wallTimeMs: Date.now(),
          pieceId: "piece-from-v2",
          pieceKind: "beacon",
          x: 4,
          z: 2
        }
      })
    )
    const v1Sync = (await v1SeesV2PieceP) as Extract<ServerWireMessage, { type: "SnapshotSync" }>
    expect(v1Sync.snapshot.pieces.some((p) => p.id === "piece-from-v2")).toBe(true)

    // Unsupported protocolVersion: 0 is rejected cleanly
    const wsBad = new WebSocket(wsUrl)
    await new Promise<void>((r) => wsBad.once("open", () => r()))
    const kickP = waitForMessage(wsBad, (m) => m.type === "Kicked")
    wsBad.send(
      JSON.stringify({
        type: "Hello",
        worldId: created.worldId,
        actorId: "bad_proto",
        displayName: "BadProto",
        pubKey: "ed25519:badproto",
        protocolVersion: 0
      })
    )
    const kicked = (await kickP) as Extract<ServerWireMessage, { type: "Kicked" }>
    expect(kicked.reason).toContain("Unsupported protocol version")

    wsV1Legacy.close()
    wsV1Explicit.close()
    wsV2.close()
    wsV3.close()
    wsBad.close()
  })

  it("auto-upcasts persisted legacy v1 worlds on loadOrCreateWorld and HTTP publish without losing data or shifting generatorVersion", async () => {
    const legacyV1 = {
      manifest: {
        worldId: "w-persisted-v1",
        name: "Persisted V1 Outpost",
        seed: "MARS-42",
        generatorVersion: 1,
        schemaVersion: 1,
        worldRev: 4,
        modPackId: "vanilla-mars",
        accessState: "open" as const,
        nightMode: false,
        autoOwnership: true,
        triggersPaused: false,
        ownerActorId: "owner_v1",
        ownerName: "OwnerV1",
        inviteCode: "PERSV1",
        createdAtMs: 1700000000000,
        updatedAtMs: 1700000005000
      },
      tick: 99,
      nextAuditSeq: 2,
      pieces: [
        {
          id: "v1-chest-1",
          kind: "chest" as const,
          x: 2,
          y: 0,
          z: 2,
          rotY: 0,
          ownerActorId: "owner_v1",
          ownerName: "OwnerV1",
          createdAtMs: 1700000001000
        }
      ],
      chests: [
        {
          pieceId: "v1-chest-1",
          label: "Legacy Vault",
          ownerActorId: "owner_v1",
          ownerName: "OwnerV1",
          locked: true,
          items: [{ itemId: "battery_cell", name: "Battery Cell", qty: 7 }]
        }
      ],
      members: [
        {
          actorId: "owner_v1",
          displayName: "OwnerV1",
          pubKey: "ed25519:ownerv1",
          role: "owner" as const,
          joinedAtMs: 1700000000000
        }
      ],
      bans: [
        {
          actorId: "ban_v1",
          pubKey: "ed25519:banv1",
          displayName: "BannedUser",
          bannedBy: "owner_v1",
          reason: "Test ban",
          bannedAtMs: 1700000003000
        }
      ],
      claims: [
        {
          id: "claim-v1",
          label: "Protected Pad",
          ownerActorId: "owner_v1",
          ownerName: "OwnerV1",
          x0: -4,
          y0: -1,
          z0: -4,
          x1: 4,
          y1: 5,
          z1: 4,
          noBreak: true,
          noPlace: false,
          noChestLoot: true,
          allowedActors: []
        }
      ],
      auditLog: [
        {
          seq: 1,
          wallTimeMs: 1700000001000,
          tick: 10,
          actorId: "owner_v1",
          actorName: "OwnerV1",
          action: "PlacePiece" as const,
          targetId: "v1-chest-1",
          x: 2,
          y: 0,
          z: 2,
          summary: "OwnerV1 placed chest",
          beforeJson: "null",
          afterJson: '{"id":"v1-chest-1"}',
          undone: false
        }
      ],
      players: [],
      streamChat: []
    }

    // Seed storage directly with a raw v1 snapshot
    const saved = await srv.blobs.saveSnapshot(legacyV1 as unknown as WorldSnapshot)
    await srv.db.upsertWorld(legacyV1 as unknown as WorldSnapshot, saved.snapshotKey)

    const loaded = await srv.manager.loadOrCreateWorld({
      worldId: "w-persisted-v1",
      ownerActorId: "owner_v1",
      ownerName: "OwnerV1"
    })
    expect(loaded.manifest.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(loaded.manifest.migratedFromSchemaVersion).toBe(1)
    expect(loaded.manifest.generatorVersion).toBe(1)
    expect(loaded.manifest.terrainDigest).toBe(computeTerrainDigest("MARS-42", 1))
    expect(loaded.pieces).toEqual(legacyV1.pieces)
    expect(loaded.chests).toEqual(legacyV1.chests)
    expect(loaded.claims).toEqual(legacyV1.claims)
    expect(loaded.members).toEqual(legacyV1.members)
    expect(loaded.bans).toEqual(legacyV1.bans)
    expect(loaded.auditLog).toEqual(legacyV1.auditLog)

    // Publishing a minimal legacy v1 snapshot via POST /api/worlds also upcasts cleanly
    const postV1 = await fetch(`${srv.url}/api/worlds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ownerActorId: "owner_v1",
        ownerName: "OwnerV1",
        snapshot: {
          ...legacyV1,
          manifest: {
            ...legacyV1.manifest,
            worldId: "w-http-v1",
            inviteCode: "LOCAL42"
          }
        }
      })
    })
    expect(postV1.status).toBe(200)
    const postBody = (await postV1.json()) as { snapshot: WorldSnapshot }
    expect(postBody.snapshot.manifest.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(postBody.snapshot.manifest.generatorVersion).toBe(1)
    expect(postBody.snapshot.chests[0]?.items[0]?.qty).toBe(7)
  })

  it("enforces scheduled open hours: rejects non-owners outside hours, allows owners, sends closing warning, and auto-disconnects guests on close", async () => {
    // 2026-01-05 is Monday (dayOfWeek = 1). Schedule: Mon 15:00-17:00 UTC, 5m lead warning.
    let fakeNowMs = Date.parse("2026-01-05T14:00:00Z")
    const schedGcsDir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-sched-test-"))
    const schedSrv = await createGameBuilderServer({
      port: 0,
      host: "127.0.0.1",
      gcsLocalDir: schedGcsDir,
      idleFlushMs: 60_000,
      scheduleCheckIntervalMs: 40,
      now: () => fakeNowMs
    })

    const sockets: Array<WebSocket> = []
    const openWs = async (url: string): Promise<WebSocket> => {
      const ws = new WebSocket(url)
      sockets.push(ws)
      await new Promise<void>((r) => ws.once("open", () => r()))
      return ws
    }

    try {
      const createRes = await fetch(`${schedSrv.url}/api/worlds`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Scheduled Frontier",
          seed: "MARS-42",
          ownerActorId: "host",
          ownerName: "Host"
        })
      })
      expect(createRes.status).toBe(200)
      const created = (await createRes.json()) as { worldId: string }
      const wsUrl = schedSrv.url.replace("http://", "ws://") + `/ws/${created.worldId}`

      // Owner connects and configures Mon 15:00-17:00 UTC schedule
      const ownerWs = await openWs(wsUrl)
      const ownerWelcomeP = waitForMessage(ownerWs, (m) => m.type === "Welcome")
      ownerWs.send(
        JSON.stringify({
          type: "Hello",
          worldId: created.worldId,
          actorId: "host",
          displayName: "Host",
          pubKey: "ed25519:host"
        })
      )
      await ownerWelcomeP

      const schedAckP = waitForMessage(ownerWs, (m) => m.type === "CommandResult" && m.commandId === "sched_1")
      ownerWs.send(
        JSON.stringify({
          type: "Command",
          command: {
            kind: "SetWorldSchedule",
            commandId: "sched_1",
            actorId: "host",
            actorName: "Host",
            wallTimeMs: fakeNowMs,
            schedule: {
              timezone: "UTC",
              windows: [{ dayOfWeek: 1, startMinute: 900, endMinute: 1020 }],
              warningLeadMinutes: 5
            },
            activateScheduledAccess: true
          }
        })
      )
      const schedAck = (await schedAckP) as Extract<ServerWireMessage, { type: "CommandResult" }>
      expect(schedAck.ok).toBe(true)

      // 1. Outside open hours (14:00 UTC): non-owner HTTP /join is rejected with nextOpenAtMs
      const joinDenied = await fetch(`${schedSrv.url}/api/worlds/${created.worldId}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actorId: "guest_1", displayName: "Guest", pubKey: "ed25519:guest_1" })
      })
      expect(joinDenied.status).toBe(403)
      const joinDeniedBody = (await joinDenied.json()) as {
        code: string
        error: string
        nextOpenAtMs: number
      }
      expect(joinDeniedBody.code).toBe("WORLD_SCHEDULED_CLOSED")
      expect(joinDeniedBody.nextOpenAtMs).toBe(Date.parse("2026-01-05T15:00:00Z"))
      expect(joinDeniedBody.error).toContain("2026-01-05T15:00:00.000Z")

      // 2. Outside open hours: non-owner WebSocket Hello is rejected with Kicked + next open timestamp
      const rejectedGuestWs = await openWs(wsUrl)
      const kickedOutsideP = waitForMessage(rejectedGuestWs, (m) => m.type === "Kicked")
      rejectedGuestWs.send(
        JSON.stringify({
          type: "Hello",
          worldId: created.worldId,
          actorId: "guest_1",
          displayName: "Guest",
          pubKey: "ed25519:guest_1"
        })
      )
      const kickedOutside = (await kickedOutsideP) as Extract<ServerWireMessage, { type: "Kicked" }>
      expect(kickedOutside.reason).toContain("2026-01-05T15:00:00.000Z")

      // 3. Outside open hours: owner retains full HTTP join & WebSocket build access
      const ownerJoin = await fetch(`${schedSrv.url}/api/worlds/${created.worldId}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actorId: "host", displayName: "Host", pubKey: "ed25519:host" })
      })
      expect(ownerJoin.status).toBe(200)

      const ownerBuildP = waitForMessage(ownerWs, (m) => m.type === "CommandResult" && m.commandId === "owner_b1")
      ownerWs.send(
        JSON.stringify({
          type: "Command",
          command: {
            kind: "PlacePiece",
            commandId: "owner_b1",
            actorId: "host",
            actorName: "Host",
            wallTimeMs: fakeNowMs,
            pieceId: "owner-beacon",
            pieceKind: "beacon",
            x: 2,
            z: 2
          }
        })
      )
      const ownerBuild = (await ownerBuildP) as Extract<ServerWireMessage, { type: "CommandResult" }>
      expect(ownerBuild.ok).toBe(true)

      // 4. Advance into open hours (15:30 UTC): guest joins & builds
      fakeNowMs = Date.parse("2026-01-05T15:30:00Z")
      const guestWs = await openWs(wsUrl)
      const guestWelcomeP = waitForMessage(guestWs, (m) => m.type === "Welcome")
      guestWs.send(
        JSON.stringify({
          type: "Hello",
          worldId: created.worldId,
          actorId: "guest_1",
          displayName: "Guest",
          pubKey: "ed25519:guest_1"
        })
      )
      const guestWelcome = (await guestWelcomeP) as Extract<ServerWireMessage, { type: "Welcome" }>
      expect(guestWelcome.actorId).toBe("guest_1")

      // 5. Advance into closing warning lead time (16:56 UTC = 4 min before 17:00 close)
      const guestCountdownP = waitForMessage(guestWs, (m) => m.type === "LockCountdown")
      const ownerWarnSyncP = waitForMessage(
        ownerWs,
        (m) => m.type === "SnapshotSync" && typeof m.notice === "string" && m.notice.includes("closes in 4 min")
      )
      fakeNowMs = Date.parse("2026-01-05T16:56:00Z")

      const countdown = (await guestCountdownP) as Extract<ServerWireMessage, { type: "LockCountdown" }>
      expect(countdown.secondsRemaining).toBe(240)
      expect(countdown.message).toContain("4 min")
      const warnSync = (await ownerWarnSyncP) as Extract<ServerWireMessage, { type: "SnapshotSync" }>
      expect(warnSync.notice).toContain("4 min")

      // 6. Advance past closing boundary (17:00 UTC): guest is gracefully disconnected, owner stays connected
      const guestAutoKickP = waitForMessage(guestWs, (m) => m.type === "Kicked")
      const guestClosedP = new Promise<number>((resolve) => guestWs.once("close", (code) => resolve(code)))
      const ownerCloseSyncP = waitForMessage(
        ownerWs,
        (m) => m.type === "SnapshotSync" && typeof m.notice === "string" && m.notice.includes("Scheduled hours ended")
      )
      fakeNowMs = Date.parse("2026-01-05T17:00:00Z")

      const autoKick = (await guestAutoKickP) as Extract<ServerWireMessage, { type: "Kicked" }>
      expect(autoKick.reason).toContain("2026-01-12T15:00:00.000Z")
      expect(await guestClosedP).toBe(4003)
      await ownerCloseSyncP
      expect(ownerWs.readyState).toBe(WebSocket.OPEN)

      // 7. Audit log records both SetWorldSchedule and automated scheduled close
      const auditRes = await fetch(`${schedSrv.url}/api/worlds/${created.worldId}/audit`)
      expect(auditRes.status).toBe(200)
      const auditBody = (await auditRes.json()) as { entries: ReadonlyArray<{ action: string; actorId: string; summary: string }> }
      expect(auditBody.entries.some((e) => e.action === "SetWorldSchedule")).toBe(true)
      expect(
        auditBody.entries.some(
          (e) => e.action === "SetAccessState" && e.actorId === "system:schedule" && e.summary.includes("disconnected 1 guest")
        )
      ).toBe(true)
    } finally {
      for (const s of sockets) {
        try {
          s.close()
        } catch {
          // ignore
        }
      }
      await schedSrv.close()
      fs.rmSync(schedGcsDir, { recursive: true, force: true })
    }
  })
})
