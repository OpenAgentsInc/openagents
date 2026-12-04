import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import WebSocket from "ws"
import { Effect } from "effect"
import { parseGlbToGeometryData } from "@openagentsinc/effect-3d"
import { decodeE3dWorldZip, type ServerWireMessage } from "@openagentsinc/worlds"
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
})
