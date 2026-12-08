import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import WebSocket from "ws"
import {
  CURRENT_PROTOCOL_VERSION,
  createWorldState,
  decodeE3dWorldZip,
  encodeE3dWorldZip,
  toWorldSnapshot,
  type ServerWireMessage
} from "@openagentsinc/worlds"
import { createGameBuilderServer, type GameBuilderServerHandle } from "../src/server/index.ts"
import {
  CAMERA_PITCH_MAX,
  CAMERA_PITCH_MIN,
  GAMEPAD_BUTTON,
  GAMEPAD_DEADZONE,
  UnifiedControls,
  applyGamepadDeadzone,
  type GamepadButtonLike,
  type GamepadLike
} from "../src/web/controls.ts"
import {
  detectGameBuilderHostPlatform,
  exportWorldZipViaHost,
  getHostProtocolVersion,
  importWorldZipViaHost,
  isHostProtocolCompatible,
  resolveGameBuilderHostBridge,
  shareInviteViaHost,
  type GameBuilderHostPlatform,
  type OpenAgentsGameBuilderHostBridge
} from "../src/web/native-bridge.ts"
import {
  deleteWorldLocal,
  listLocalWorlds,
  loadLastLocalWorld,
  loadWorldLocal,
  saveWorldLocal
} from "../src/web/storage.ts"

const makeGamepad = (overrides?: {
  id?: string
  connected?: boolean
  axes?: ReadonlyArray<number>
  pressedButtons?: ReadonlyArray<number>
  buttonValues?: Record<number, number>
}): GamepadLike => {
  const pressedSet = new Set(overrides?.pressedButtons ?? [])
  const valueMap = overrides?.buttonValues ?? {}
  const buttons: Array<GamepadButtonLike> = Array.from({ length: 16 }, (_, idx) => {
    const val = valueMap[idx] ?? (pressedSet.has(idx) ? 1 : 0)
    return { pressed: pressedSet.has(idx) || val >= 0.5, value: val }
  })
  return {
    id: overrides?.id ?? "Standard Gamepad (Xbox Wireless Controller)",
    connected: overrides?.connected ?? true,
    axes: overrides?.axes ?? [0, 0, 0, 0],
    buttons
  }
}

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

describe("UnifiedControls W3C Gamepad API + Keyboard + Touch coexistence (#14484)", () => {
  it("applies 0.15 deadzone to left/right sticks and updates movement & clamped camera look", () => {
    expect(applyGamepadDeadzone(0.14)).toBe(0)
    expect(applyGamepadDeadzone(-0.15)).toBe(0)
    expect(applyGamepadDeadzone(1)).toBeCloseTo(1, 5)
    expect(applyGamepadDeadzone(-1)).toBeCloseTo(-1, 5)
    expect(applyGamepadDeadzone(0.575)).toBeCloseTo(0.5, 4)

    const controls = new UnifiedControls()
    const initialYaw = controls.state.yaw
    const initialPitch = controls.state.pitch

    // Within 0.15 deadzone -> no drift
    controls.pollGamepad(0.05, [makeGamepad({ axes: [0.12, -0.14, 0.1, -0.15] })])
    expect(controls.state.gamepadConnected).toBe(true)
    expect(controls.state.moveX).toBe(0)
    expect(controls.state.moveZ).toBe(0)
    expect(controls.state.yaw).toBe(initialYaw)
    expect(controls.state.pitch).toBe(initialPitch)

    // Above deadzone -> movement & camera look update cleanly
    const snap = controls.pollGamepad(0.1, [makeGamepad({ axes: [0.85, -0.6, 1.0, 1.0] })])
    expect(snap.leftX).toBeGreaterThan(0.7)
    expect(snap.leftZ).toBeLessThan(-0.4)
    expect(controls.state.moveX).toBeCloseTo(snap.leftX, 5)
    expect(controls.state.moveZ).toBeCloseTo(snap.leftZ, 5)
    expect(controls.state.yaw).toBeLessThan(initialYaw)
    expect(controls.state.pitch).toBeGreaterThan(initialPitch)

    // Extreme right stick Y clamps camera pitch to [CAMERA_PITCH_MIN, CAMERA_PITCH_MAX]
    for (let i = 0; i < 30; i++) {
      controls.pollGamepad(0.1, [makeGamepad({ axes: [0, 0, 0, 1] })])
    }
    expect(controls.state.pitch).toBeLessThanOrEqual(CAMERA_PITCH_MAX)
    for (let i = 0; i < 30; i++) {
      controls.pollGamepad(0.1, [makeGamepad({ axes: [0, 0, 0, -1] })])
    }
    expect(controls.state.pitch).toBeGreaterThanOrEqual(CAMERA_PITCH_MIN)
    expect(GAMEPAD_DEADZONE).toBe(0.15)
  })

  it("handles jump hold and edge-triggered place/break/chest/inspect/hotbar buttons", () => {
    const controls = new UnifiedControls()
    const events: Array<string> = []
    controls.setCallbacks({
      onPlace: () => events.push("place"),
      onBreak: () => events.push("break"),
      onOpenChest: () => events.push("chest"),
      onInspect: () => events.push("inspect"),
      onSelectSlot: (slot) => events.push(`slot:${slot}`)
    })

    // Press A (jump), RT (place via analog value 0.8), RB (next slot -> 1), X (chest), Y (inspect)
    controls.pollGamepad(0.016, [
      makeGamepad({
        pressedButtons: [
          GAMEPAD_BUTTON.JUMP,
          GAMEPAD_BUTTON.HOTBAR_NEXT,
          GAMEPAD_BUTTON.OPEN_CHEST,
          GAMEPAD_BUTTON.INSPECT
        ],
        buttonValues: { [GAMEPAD_BUTTON.PLACE]: 0.8 }
      })
    ])
    expect(controls.state.jump).toBe(true)
    expect(events).toEqual(["place", "chest", "inspect", "slot:1"])

    // Holding same buttons on next frame must NOT re-trigger edge actions
    controls.pollGamepad(0.016, [
      makeGamepad({
        pressedButtons: [
          GAMEPAD_BUTTON.JUMP,
          GAMEPAD_BUTTON.HOTBAR_NEXT,
          GAMEPAD_BUTTON.OPEN_CHEST,
          GAMEPAD_BUTTON.INSPECT
        ],
        buttonValues: { [GAMEPAD_BUTTON.PLACE]: 0.9 }
      })
    ])
    expect(controls.state.jump).toBe(true)
    expect(events).toEqual(["place", "chest", "inspect", "slot:1"])

    // Release all, then press LT (break) and LB twice (slot 1 -> 0 -> 5 wrap-around)
    controls.pollGamepad(0.016, [makeGamepad()])
    expect(controls.state.jump).toBe(false)

    controls.pollGamepad(0.016, [
      makeGamepad({
        pressedButtons: [GAMEPAD_BUTTON.HOTBAR_PREV],
        buttonValues: { [GAMEPAD_BUTTON.BREAK]: 0.95 }
      })
    ])
    controls.pollGamepad(0.016, [makeGamepad()])
    controls.pollGamepad(0.016, [makeGamepad({ pressedButtons: [GAMEPAD_BUTTON.HOTBAR_PREV] })])

    expect(events).toEqual(["place", "chest", "inspect", "slot:1", "break", "slot:0", "slot:5"])
  })

  it("coexists cleanly with keyboard and mobile touch stick inputs", () => {
    const controls = new UnifiedControls()

    // Touch stick right + gamepad left stick forward + keyboard jump
    controls.setTouchStick(0.5, 0)
    controls.setKeyState(" ", true)
    controls.pollGamepad(0.016, [makeGamepad({ axes: [0, -1, 0, 0] })])

    expect(controls.state.moveX).toBeCloseTo(0.5, 5)
    expect(controls.state.moveZ).toBeCloseTo(-1, 5)
    expect(controls.state.jump).toBe(true)

    // Keyboard 'a' cancels positive moveX partially while touchJump keeps jump active after space release
    controls.setKeyState(" ", false)
    controls.setTouchJump(true)
    controls.setKeyState("a", true)
    expect(controls.state.moveX).toBeCloseTo(-0.5, 5)
    expect(controls.state.jump).toBe(true)

    // Disconnecting gamepad clears only gamepad vectors, preserving touch & keyboard
    controls.pollGamepad(0.016, [null])
    expect(controls.state.gamepadConnected).toBe(false)
    expect(controls.state.moveX).toBeCloseTo(-0.5, 5)
    expect(controls.state.moveZ).toBe(0)
    expect(controls.state.jump).toBe(true)
  })
})

describe("OpenAgentsGameBuilderHostBridge across web, desktop, ios, and android (#14484)", () => {
  const createSimulatedNativeHost = (
    platform: Exclude<GameBuilderHostPlatform, "web">
  ): {
    host: OpenAgentsGameBuilderHostBridge
    shares: Array<{ title: string; text: string; url: string }>
    exported: Array<{ filename: string; bytes: Uint8Array }>
    backingStore: Map<string, string>
  } => {
    const shares: Array<{ title: string; text: string; url: string }> = []
    const exported: Array<{ filename: string; bytes: Uint8Array }> = []
    const backingStore = new Map<string, string>()
    const metaStore = new Map<string, string>()
    let lastExported: { filename: string; bytes: Uint8Array } | null = null

    const host: OpenAgentsGameBuilderHostBridge = {
      platform,
      protocolVersion: CURRENT_PROTOCOL_VERSION,
      shareInvite: async (payload) => {
        shares.push(payload)
        return { ok: true, method: "native" }
      },
      exportWorldZip: async (filename, bytes) => {
        const copy = new Uint8Array(bytes)
        lastExported = { filename, bytes: copy }
        exported.push(lastExported)
        return { ok: true, method: "native", filePath: `/${platform}/worlds/${filename}` }
      },
      importWorldZip: async () => lastExported,
      storage: {
        readWorld: async (worldId) => backingStore.get(worldId) ?? null,
        writeWorld: async (worldId, json) => {
          backingStore.set(worldId, json)
        },
        listWorldIds: async () => Array.from(backingStore.keys()),
        deleteWorld: async (worldId) => backingStore.delete(worldId),
        readMeta: async (key) => metaStore.get(key) ?? null,
        writeMeta: async (key, value) => {
          metaStore.set(key, value)
        }
      }
    }

    return { host, shares, exported, backingStore }
  }

  for (const platform of ["desktop", "ios", "android"] as const) {
    it(`exercises native share, zip export/import, persistent storage, and protocol parity on ${platform}`, async () => {
      const sim = createSimulatedNativeHost(platform)
      const env = { hostWindow: { __OPENAGENTS_GAMEBUILDER_HOST__: sim.host } }

      expect(detectGameBuilderHostPlatform(env)).toBe(platform)
      expect(getHostProtocolVersion(env)).toBe(CURRENT_PROTOCOL_VERSION)
      expect(isHostProtocolCompatible(env)).toBe(true)

      const resolved = resolveGameBuilderHostBridge(env)
      expect(resolved.platform).toBe(platform)
      expect(resolved.protocolVersion).toBe(CURRENT_PROTOCOL_VERSION)

      // Native invite share sheet
      const shareRes = await shareInviteViaHost(
        {
          title: "Frontier Outpost",
          text: "Join Frontier Outpost",
          url: "https://gamebuilder.openagents.com/j/XDEV01"
        },
        env
      )
      expect(shareRes.ok).toBe(true)
      expect(shareRes.method).toBe("native")
      expect(sim.shares).toHaveLength(1)

      // Persistent native world storage via storage.ts helpers
      const world = createWorldState({
        worldId: `world_${platform}_1`,
        name: `${platform} Outpost`,
        seed: `SEED-${platform.toUpperCase()}`,
        inviteCode: "OUTP01",
        ownerActorId: `actor_${platform}`,
        ownerName: platform
      })
      const snap = toWorldSnapshot(world)
      await saveWorldLocal(snap, env)

      const loaded = await loadWorldLocal(snap.manifest.worldId, env)
      expect(loaded?.manifest.seed).toBe(snap.manifest.seed)
      const last = await loadLastLocalWorld(env)
      expect(last?.manifest.worldId).toBe(snap.manifest.worldId)
      const all = await listLocalWorlds(env)
      expect(all.map((w) => w.worldId)).toEqual([snap.manifest.worldId])

      // Native zip export & import round-trip
      const zipBytes = encodeE3dWorldZip(snap)
      const expRes = await exportWorldZipViaHost("outpost", zipBytes, env)
      expect(expRes.ok).toBe(true)
      expect(expRes.method).toBe("native")
      expect(sim.exported[0]?.filename).toBe("outpost.e3dworld.zip")

      const imported = await importWorldZipViaHost(env)
      expect(imported).not.toBeNull()
      const decoded = decodeE3dWorldZip(imported!.bytes)
      expect(decoded.manifest.worldId).toBe(snap.manifest.worldId)
      expect(decoded.manifest.seed).toBe(snap.manifest.seed)

      // Delete stored world
      expect(await deleteWorldLocal(snap.manifest.worldId, env)).toBe(true)
      expect(await loadWorldLocal(snap.manifest.worldId, env)).toBeNull()
    })
  }

  it("falls back cleanly on web: navigator.share -> clipboard copy, and pins protocol version", async () => {
    const emptyEnv = { hostWindow: {} }
    expect(detectGameBuilderHostPlatform(emptyEnv)).toBe("web")
    expect(getHostProtocolVersion(emptyEnv)).toBe(CURRENT_PROTOCOL_VERSION)
    expect(isHostProtocolCompatible(emptyEnv)).toBe(true)

    const webShareFn = vi.fn(async () => undefined)
    const webShareRes = await shareInviteViaHost(
      { title: "Mars", text: "Join Mars", url: "https://example.com/j/W1" },
      { hostWindow: {}, nav: { share: webShareFn } }
    )
    expect(webShareRes).toEqual({ ok: true, method: "web-share" })
    expect(webShareFn).toHaveBeenCalledTimes(1)

    const copied: Array<string> = []
    const clipRes = await shareInviteViaHost(
      { title: "Mars", text: "Join Mars", url: "https://example.com/j/W2" },
      {
        hostWindow: {},
        nav: {
          clipboard: {
            writeText: async (txt) => {
              copied.push(txt)
            }
          }
        }
      }
    )
    expect(clipRes).toEqual({ ok: true, method: "clipboard" })
    expect(copied).toEqual(["https://example.com/j/W2"])
  })
})

describe("Live 4-platform cross-device multiplayer parity (web + desktop + ios + android)", () => {
  let srv: GameBuilderServerHandle
  let tmpGcsDir: string

  beforeAll(async () => {
    tmpGcsDir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-xdev-test-"))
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

  it("connects web, desktop, ios, and android clients simultaneously on one unified protocol version", async () => {
    const createRes = await fetch(`${srv.url}/api/worlds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Cross-Device Frontier",
        seed: "XDEV-2026",
        ownerActorId: "player_web",
        ownerName: "Web Explorer",
        starterTemplateId: "mars-solar-farm"
      })
    })
    expect(createRes.status).toBe(200)
    const created = (await createRes.json()) as { worldId: string; inviteCode: string }
    const wsUrl = srv.url.replace("http://", "ws://") + `/ws/${created.worldId}`

    const platforms: ReadonlyArray<GameBuilderHostPlatform> = ["web", "desktop", "ios", "android"]
    const sockets: Array<{ platform: GameBuilderHostPlatform; actorId: string; ws: WebSocket }> = []

    try {
      for (const platform of platforms) {
        const actorId = `player_${platform}`
        const ws = new WebSocket(wsUrl)
        await new Promise<void>((r) => ws.once("open", () => r()))
        const welcomeP = waitForMessage(ws, (m) => m.type === "Welcome")
        ws.send(
          JSON.stringify({
            type: "Hello",
            worldId: created.worldId,
            actorId,
            displayName: `${platform.toUpperCase()} Client`,
            pubKey: `ed25519:${platform}`,
            protocolVersion: CURRENT_PROTOCOL_VERSION
          })
        )
        const welcome = (await welcomeP) as Extract<ServerWireMessage, { type: "Welcome" }>
        expect(welcome.protocolVersion).toBe(CURRENT_PROTOCOL_VERSION)
        expect(welcome.serverProtocolVersion).toBe(CURRENT_PROTOCOL_VERSION)
        sockets.push({ platform, actorId, ws })
      }

      // Each platform client places a distinct piece and all 4 clients observe every piece live
      for (let i = 0; i < sockets.length; i++) {
        const sender = sockets[i]!
        const pieceId = `piece_${sender.platform}`
        const commandId = `cmd_${sender.platform}_${i}`
        const pieceX = 8 + i * 3
        const pieceZ = 4 + i * 2
        const ackP = waitForMessage(
          sender.ws,
          (m) => m.type === "CommandResult" && m.commandId === commandId
        )
        const syncListeners = sockets.map((peer) =>
          waitForMessage(
            peer.ws,
            (m) =>
              m.type === "SnapshotSync" &&
              m.snapshot.pieces.some((p) => p.id === pieceId && p.ownerActorId === sender.actorId)
          )
        )
        sender.ws.send(
          JSON.stringify({
            type: "Command",
            command: {
              kind: "PlacePiece",
              commandId,
              actorId: sender.actorId,
              actorName: `${sender.platform.toUpperCase()} Client`,
              wallTimeMs: Date.now(),
              pieceId,
              pieceKind: "solar_panel",
              x: pieceX,
              z: pieceZ
            }
          })
        )
        const ack = (await ackP) as Extract<ServerWireMessage, { type: "CommandResult" }>
        expect(ack.ok).toBe(true)
        const syncs = await Promise.all(syncListeners)
        expect(syncs).toHaveLength(4)
      }

      // Verify downloaded .e3dworld.zip contains all 4 players and all 4 cross-platform pieces
      const zipRes = await fetch(`${srv.url}/api/worlds/${created.worldId}/download`)
      expect(zipRes.status).toBe(200)
      const snap = decodeE3dWorldZip(new Uint8Array(await zipRes.arrayBuffer()))
      const placedBySet = new Set(snap.pieces.map((p) => p.ownerActorId))
      for (const platform of platforms) {
        expect(placedBySet.has(`player_${platform}`)).toBe(true)
      }
      const memberIds = new Set(snap.members.map((m) => m.actorId))
      for (const platform of platforms) {
        expect(memberIds.has(`player_${platform}`)).toBe(true)
      }
    } finally {
      for (const s of sockets) {
        if (s.ws.readyState === WebSocket.OPEN) {
          s.ws.close()
        }
      }
    }
  })
})
