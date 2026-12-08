import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import WebSocket from "ws"
import type { ServerWireMessage } from "@openagentsinc/worlds"
import { createGameBuilderServer } from "../src/server/index.ts"
import {
  LanDiscoveryService,
  startLanWorldHost,
  type LanWorldHostHandle
} from "../src/server/lan-host.ts"
import {
  discoverLanWorlds,
  parseLanJoinTarget,
  promoteLanWorldToCloud,
  resolveLanJoinTarget,
  startLocalLanHost
} from "../src/web/lan-discovery.ts"

const waitForMessage = (
  ws: WebSocket,
  predicate: (msg: ServerWireMessage) => boolean,
  timeoutMs = 5_000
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

const waitUntil = async (
  check: () => boolean,
  timeoutMs = 4_000,
  intervalMs = 25
): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`)
}

const openWs = async (url: string): Promise<WebSocket> => {
  const ws = new WebSocket(url)
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve())
    ws.once("error", reject)
  })
  return ws
}

describe("@openagentsinc/gamebuilder — LAN World Host & UDP Discovery", () => {
  const cleanups: Array<() => Promise<void> | void> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!
      await fn()
    }
  })

  it("starts a local LAN host with zero external network calls and serves info, peers, /j/<CODE>, and SVG QR", async () => {
    const host = await startLanWorldHost({
      host: "127.0.0.1",
      port: 0,
      worldName: "Backyard Outpost",
      hostName: "LocalHost",
      seed: "LAN-77",
      ownerActorId: "host_1",
      enableDiscovery: false
    })
    cleanups.push(() => host.close())

    expect(host.lanIp).toBe("127.0.0.1")
    expect(host.port).toBeGreaterThan(0)
    expect(host.lanUrl).toBe(`http://127.0.0.1:${host.port}/j/${host.inviteCode}`)
    expect(host.wsUrl).toBe(`ws://127.0.0.1:${host.port}/ws/${encodeURIComponent(host.worldId)}`)
    expect(host.qrSvg).toContain("<svg")
    expect(host.transportMetadata.mode).toBe("lan")

    const infoRes = await fetch(`http://127.0.0.1:${host.port}/api/lan/info`)
    expect(infoRes.status).toBe(200)
    const info = (await infoRes.json()) as {
      ok: boolean
      mode: string
      worldId: string
      worldName: string
      hostName: string
      inviteCode: string
      lanUrl: string
      wsUrl: string
      qrSvg: string
      playerCount: number
      seed: string
      protocolVersion: number
    }
    expect(info.ok).toBe(true)
    expect(info.mode).toBe("lan")
    expect(info.worldId).toBe(host.worldId)
    expect(info.worldName).toBe("Backyard Outpost")
    expect(info.hostName).toBe("LocalHost")
    expect(info.inviteCode).toBe(host.inviteCode)
    expect(info.lanUrl).toBe(host.lanUrl)
    expect(info.wsUrl).toBe(host.wsUrl)
    expect(info.qrSvg).toContain("<svg")
    expect(info.playerCount).toBe(0)
    expect(info.seed).toBe("LAN-77")
    expect(info.protocolVersion).toBe(1)

    const peersRes = await fetch(`http://127.0.0.1:${host.port}/api/lan/peers`)
    expect(peersRes.status).toBe(200)
    const peersBody = (await peersRes.json()) as { peers: Array<{ worldId: string }> }
    expect(peersBody.peers.some((p) => p.worldId === host.worldId)).toBe(true)

    const qrRes = await fetch(`http://127.0.0.1:${host.port}/api/lan/qr.svg`)
    expect(qrRes.status).toBe(200)
    expect(qrRes.headers.get("content-type")).toContain("image/svg+xml")
    expect(await qrRes.text()).toContain("<svg")

    const joinHtmlRes = await fetch(host.lanUrl)
    expect(joinHtmlRes.status).toBe(200)
    const html = await joinHtmlRes.text()
    expect(html).toContain("Backyard Outpost")
    expect(html).toContain("<svg")
    expect(html).toContain(host.lanUrl)

    const joinJsonRes = await fetch(`${host.lanUrl}?format=json`)
    expect(joinJsonRes.status).toBe(200)
    const joinJson = (await joinJsonRes.json()) as { ok: boolean; info: { worldId: string } }
    expect(joinJson.ok).toBe(true)
    expect(joinJson.info.worldId).toBe(host.worldId)
  })

  it("advertises LAN worlds via UDP beacon, discovers them on a second listener, and prunes on stop and TTL expiry", async () => {
    const udpPort = 43_000 + Math.floor(Math.random() * 10_000)

    const listener = new LanDiscoveryService({
      port: udpPort,
      multicastInterface: "127.0.0.1",
      beaconIntervalMs: 80,
      peerTtlMs: 320,
      pruneIntervalMs: 40
    })
    await listener.start()
    cleanups.push(() => listener.stop())

    const host: LanWorldHostHandle = await startLanWorldHost({
      host: "127.0.0.1",
      port: 0,
      worldName: "WiFi Frontier",
      hostName: "TableHost",
      seed: "WIFI-99",
      discoveryOptions: {
        port: udpPort,
        multicastInterface: "127.0.0.1",
        beaconIntervalMs: 60,
        peerTtlMs: 320,
        pruneIntervalMs: 40,
        unicastTargets: ["127.0.0.1"]
      }
    })
    cleanups.push(() => host.close())

    await waitUntil(() => listener.listPeers().some((p) => p.worldId === host.worldId))
    const found = listener.listPeers().find((p) => p.worldId === host.worldId)!
    expect(found.worldName).toBe("WiFi Frontier")
    expect(found.hostName).toBe("TableHost")
    expect(found.inviteCode).toBe(host.inviteCode)
    expect(found.lanUrl).toBe(host.lanUrl)
    expect(found.wsUrl).toBe(host.wsUrl)
    expect(found.seed).toBe("WIFI-99")
    expect(found.protocolVersion).toBe(1)

    // Stopping host sends bye packet and prunes immediately on listener
    await host.close()
    await waitUntil(() => !listener.listPeers().some((p) => p.worldId === host.worldId))

    // Test silent drop (no bye packet) -> pruned strictly by TTL expiry
    const silentAdvertiser = new LanDiscoveryService({
      port: udpPort,
      multicastInterface: "127.0.0.1",
      beaconIntervalMs: 60,
      peerTtlMs: 320,
      unicastTargets: ["127.0.0.1"]
    })
    await silentAdvertiser.start()
    cleanups.push(() => silentAdvertiser.stop({ sendBye: false }))

    silentAdvertiser.advertise({
      worldId: "w_ttl_test",
      worldName: "Ephemeral LAN",
      hostName: "GhostHost",
      inviteCode: "TTL123",
      lanUrl: "http://127.0.0.1:9999/j/TTL123",
      wsUrl: "ws://127.0.0.1:9999/ws/w_ttl_test",
      playerCount: 1,
      seed: "TTL-1",
      protocolVersion: 1
    })

    await waitUntil(() => listener.listPeers().some((p) => p.worldId === "w_ttl_test"))
    await silentAdvertiser.stop({ sendBye: false })
    await waitUntil(() => !listener.listPeers().some((p) => p.worldId === "w_ttl_test"), 2_000)
  })

  it("supports two real account-free WebSocket clients building, protection & audit enforcement, and seamless drop/rejoin", async () => {
    const host = await startLanWorldHost({
      host: "127.0.0.1",
      port: 0,
      worldName: "Living Room Build",
      hostName: "PlayerA",
      seed: "ROOM-1",
      ownerActorId: "player_a",
      enableDiscovery: false
    })
    cleanups.push(() => host.close())

    // Client A (owner) joins with no account
    const wsA = await openWs(host.wsUrl)
    cleanups.push(() => {
      wsA.close()
    })
    const welcomeAP = waitForMessage(wsA, (m) => m.type === "Welcome")
    wsA.send(
      JSON.stringify({
        type: "Hello",
        worldId: host.worldId,
        actorId: "player_a",
        displayName: "PlayerA",
        pubKey: "ed25519:player_a"
      })
    )
    const welcomeA = (await welcomeAP) as Extract<ServerWireMessage, { type: "Welcome" }>
    expect(welcomeA.role).toBe("owner")

    // Client B (guest builder) joins with no account
    const wsB = await openWs(host.wsUrl)
    cleanups.push(() => {
      wsB.close()
    })
    const welcomeBP = waitForMessage(wsB, (m) => m.type === "Welcome")
    wsB.send(
      JSON.stringify({
        type: "Hello",
        worldId: host.worldId,
        actorId: "player_b",
        displayName: "PlayerB",
        pubKey: "ed25519:player_b"
      })
    )
    const welcomeB = (await welcomeBP) as Extract<ServerWireMessage, { type: "Welcome" }>
    expect(welcomeB.role).toBe("builder")
    expect(welcomeB.resumeToken).toBeTruthy()
    expect(host.getPlayerCount()).toBe(2)

    // Client A places a piece and creates a protected claim around it
    const placeAP = waitForMessage(wsA, (m) => m.type === "CommandResult" && m.commandId === "cmd_a1")
    wsA.send(
      JSON.stringify({
        type: "Command",
        command: {
          kind: "PlacePiece",
          commandId: "cmd_a1",
          actorId: "player_a",
          actorName: "PlayerA",
          wallTimeMs: Date.now(),
          pieceId: "owner_beacon",
          pieceKind: "beacon",
          x: 2,
          z: 2
        }
      })
    )
    const placeA = (await placeAP) as Extract<ServerWireMessage, { type: "CommandResult" }>
    expect(placeA.ok).toBe(true)

    const claimAP = waitForMessage(wsA, (m) => m.type === "CommandResult" && m.commandId === "cmd_claim")
    wsA.send(
      JSON.stringify({
        type: "Command",
        command: {
          kind: "CreateClaim",
          commandId: "cmd_claim",
          actorId: "player_a",
          actorName: "PlayerA",
          wallTimeMs: Date.now(),
          claimId: "safe_zone_1",
          label: "Owner Base",
          x0: -2,
          y0: -10,
          z0: -2,
          x1: 6,
          y1: 20,
          z1: 6,
          noBreak: true,
          noPlace: true,
          noChestLoot: true,
          allowedActors: []
        }
      })
    )
    const claimA = (await claimAP) as Extract<ServerWireMessage, { type: "CommandResult" }>
    expect(claimA.ok).toBe(true)

    // Client B builds outside the claim -> succeeds
    const placeBP = waitForMessage(wsB, (m) => m.type === "CommandResult" && m.commandId === "cmd_b1")
    wsB.send(
      JSON.stringify({
        type: "Command",
        command: {
          kind: "PlacePiece",
          commandId: "cmd_b1",
          actorId: "player_b",
          actorName: "PlayerB",
          wallTimeMs: Date.now(),
          pieceId: "guest_solar",
          pieceKind: "solar_panel",
          x: 12,
          z: 12
        }
      })
    )
    const placeB = (await placeBP) as Extract<ServerWireMessage, { type: "CommandResult" }>
    expect(placeB.ok).toBe(true)

    // Client B attempts to break owner's protected piece -> authoritatively rejected
    const breakDeniedP = waitForMessage(
      wsB,
      (m) => m.type === "CommandResult" && m.commandId === "cmd_b_break"
    )
    wsB.send(
      JSON.stringify({
        type: "Command",
        command: {
          kind: "BreakPiece",
          commandId: "cmd_b_break",
          actorId: "player_b",
          actorName: "PlayerB",
          wallTimeMs: Date.now(),
          pieceId: "owner_beacon"
        }
      })
    )
    const breakDenied = (await breakDeniedP) as Extract<ServerWireMessage, { type: "CommandResult" }>
    expect(breakDenied.ok).toBe(false)
    expect(breakDenied.reason).toBeTruthy()

    // Audit log records accepted placements & claim
    const auditP = waitForMessage(wsA, (m) => m.type === "AuditResult" && m.requestId === "aud_1")
    wsA.send(JSON.stringify({ type: "AuditQuery", requestId: "aud_1" }))
    const auditMsg = (await auditP) as Extract<ServerWireMessage, { type: "AuditResult" }>
    expect(auditMsg.entries.some((e) => e.targetId === "owner_beacon")).toBe(true)
    expect(auditMsg.entries.some((e) => e.targetId === "guest_solar")).toBe(true)

    // Client B drops and seamlessly rejoins without restarting the LAN host
    wsB.close()
    await waitUntil(() => host.getPlayerCount() === 1)

    const wsB2 = await openWs(host.wsUrl)
    cleanups.push(() => {
      wsB2.close()
    })
    const resumeBP = waitForMessage(wsB2, (m) => m.type === "Welcome")
    wsB2.send(
      JSON.stringify({
        type: "Resume",
        worldId: host.worldId,
        actorId: "player_b",
        resumeToken: welcomeB.resumeToken,
        sessionGen: welcomeB.sessionGen
      })
    )
    const resumedB = (await resumeBP) as Extract<ServerWireMessage, { type: "Welcome" }>
    expect(resumedB.resumed).toBe(true)
    expect(resumedB.sessionGen).toBe(welcomeB.sessionGen + 1)
    expect(resumedB.snapshot.pieces.some((p) => p.id === "owner_beacon")).toBe(true)
    expect(resumedB.snapshot.pieces.some((p) => p.id === "guest_solar")).toBe(true)
    expect(host.getPlayerCount()).toBe(2)
  })

  it("exposes GET /api/lan/worlds and POST /api/lan/host on GameBuilder server and promotes LAN world to cloud", async () => {
    const tmpGcsDir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-lan-cloud-test-"))
    const udpPort = 44_000 + Math.floor(Math.random() * 10_000)

    const srv = await createGameBuilderServer({
      port: 0,
      host: "127.0.0.1",
      gcsLocalDir: tmpGcsDir,
      lanDiscovery: {
        port: udpPort,
        multicastInterface: "127.0.0.1",
        beaconIntervalMs: 100,
        peerTtlMs: 2_000,
        unicastTargets: ["127.0.0.1"]
      }
    })
    cleanups.push(async () => {
      await srv.close()
      fs.rmSync(tmpGcsDir, { recursive: true, force: true })
    })

    // Start local LAN host through GameBuilder server POST /api/lan/host
    const started = await startLocalLanHost(
      {
        name: "Couch Co-op Base",
        seed: "COOP-42",
        ownerActorId: "host_couch",
        ownerName: "CouchHost",
        host: "127.0.0.1",
        port: 0
      },
      srv.url
    )
    expect(started.ok).toBe(true)
    expect(started.lanUrl).toContain(`/j/${started.inviteCode}`)
    expect(started.qrSvg).toContain("<svg")

    // Client discovers it via GET /api/lan/worlds
    const discovered = await discoverLanWorlds(srv.url)
    expect(discovered.some((w) => w.worldId === started.worldId)).toBe(true)

    // Manual IP / QR URL parser & resolver work cleanly
    const parsedUrl = parseLanJoinTarget(started.lanUrl)
    expect(parsedUrl?.kind).toBe("lan-url")
    const parsedIpPort = parseLanJoinTarget(`127.0.0.1:${started.host.port}`)
    expect(parsedIpPort?.kind).toBe("lan-url")
    const parsedCode = parseLanJoinTarget("ABC123")
    expect(parsedCode).toEqual({ kind: "invite-code", code: "ABC123" })

    const resolved = await resolveLanJoinTarget(`127.0.0.1:${started.host.port}`)
    expect(resolved?.worldId).toBe(started.worldId)
    expect(resolved?.wsUrl).toBe(started.wsUrl)

    // Build a piece on the LAN host before promoting to cloud
    const ws = await openWs(started.wsUrl)
    cleanups.push(() => {
      ws.close()
    })
    const welcomeP = waitForMessage(ws, (m) => m.type === "Welcome")
    ws.send(
      JSON.stringify({
        type: "Hello",
        worldId: started.worldId,
        actorId: "host_couch",
        displayName: "CouchHost",
        pubKey: "ed25519:host_couch"
      })
    )
    await welcomeP

    const placeP = waitForMessage(ws, (m) => m.type === "CommandResult" && m.commandId === "lan_p1")
    ws.send(
      JSON.stringify({
        type: "Command",
        command: {
          kind: "PlacePiece",
          commandId: "lan_p1",
          actorId: "host_couch",
          actorName: "CouchHost",
          wallTimeMs: Date.now(),
          pieceId: "lan_bridge_1",
          pieceKind: "bridge",
          x: 4,
          z: 5
        }
      })
    )
    const placeRes = (await placeP) as Extract<ServerWireMessage, { type: "CommandResult" }>
    expect(placeRes.ok).toBe(true)

    // Promote the locally hosted LAN world snapshot seamlessly to the cloud server
    const lanOrigin = new URL(started.lanUrl).origin
    const promoted = await promoteLanWorldToCloud({
      lanOrigin,
      worldId: started.worldId,
      cloudOrigin: srv.url,
      ownerActorId: "host_couch",
      ownerName: "CouchHost",
      ownerPubKey: "ed25519:host_couch"
    })
    expect(promoted.worldId).toBe(started.worldId)
    expect(promoted.qrSvg).toContain("<svg")
    expect(promoted.snapshot.pieces.some((p) => p.id === "lan_bridge_1")).toBe(true)

    // Verify promoted world is retrievable on the cloud server
    const cloudSnapRes = await fetch(`${srv.url}/api/worlds/${encodeURIComponent(promoted.worldId)}`)
    expect(cloudSnapRes.status).toBe(200)
    const cloudSnap = (await cloudSnapRes.json()) as { snapshot: { pieces: Array<{ id: string }> } }
    expect(cloudSnap.snapshot.pieces.some((p) => p.id === "lan_bridge_1")).toBe(true)
  })
})
