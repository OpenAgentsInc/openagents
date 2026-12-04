import { describe, expect, it } from "vitest"
import { Effect } from "effect"
import {
  AudioEngine,
  HeadlessAudioLayer,
  MemoryTransportHub,
  parseGlbToGeometryData
} from "@openagentsinc/effect-3d"
import {
  applyWorldCommand,
  buildUtilityBotGlbBytes,
  computeWorldStateHash,
  createWorldState,
  decodeE3dWorldZip,
  encodeE3dWorldZip,
  encodeQrMatrix,
  fromWorldSnapshot,
  generateWorldLayout,
  joinOrResumePlayer,
  markPlayerConnectionState,
  queryAuditLog,
  renderQrSvg,
  sampleTerrainHeight,
  stepWorldTick,
  toWorldSnapshot,
  type WorldCommand,
  type WorldSimState
} from "./index.ts"

describe("@openagentsinc/worlds — Deterministic Multiplayer Worlds Engine", () => {
  it("generates bit-identical seeded worlds offline and persists builds + chests", () => {
    const a = generateWorldLayout("MARS-42", 1)
    const b = generateWorldLayout("MARS-42", 1)
    expect(a.terrainDigest).toBe(b.terrainDigest)
    expect(a.landmarks).toEqual(b.landmarks)
    expect(sampleTerrainHeight("MARS-42", 14.5, -9.2)).toBe(sampleTerrainHeight("MARS-42", 14.5, -9.2))

    let state = createWorldState({
      worldId: "w-offline-1",
      name: "Frontier Mars-42",
      seed: "MARS-42",
      ownerActorId: "host",
      ownerName: "Host",
      inviteCode: "MARS42"
    })

    state = applyWorldCommand(state, {
      kind: "PlacePiece",
      commandId: "c1",
      actorId: "host",
      actorName: "Host",
      wallTimeMs: 1700000001000,
      pieceId: "hab-1",
      pieceKind: "hab_wall",
      x: -2,
      z: 2
    }).state

    state = applyWorldCommand(state, {
      kind: "PlacePiece",
      commandId: "c2",
      actorId: "host",
      actorName: "Host",
      wallTimeMs: 1700000002000,
      pieceId: "chest-1",
      pieceKind: "chest",
      x: 0,
      z: 2
    }).state

    state = applyWorldCommand(state, {
      kind: "ChestPut",
      commandId: "c3",
      actorId: "host",
      actorName: "Host",
      wallTimeMs: 1700000003000,
      pieceId: "chest-1",
      itemId: "battery_cell",
      itemName: "Battery Cell",
      qty: 2
    }).state

    const reloaded = fromWorldSnapshot(JSON.parse(JSON.stringify(toWorldSnapshot(state))))
    expect(computeWorldStateHash(reloaded)).toBe(computeWorldStateHash(state))
    expect(reloaded.chests["chest-1"]?.items).toEqual([
      { itemId: "battery_cell", name: "Battery Cell", qty: 2 }
    ])
  })

  it("supports QR invites, MemoryTransport drop/rejoin, host-offline builds, and .e3dworld.zip portability", async () => {
    const qr = encodeQrMatrix("https://gamebuilder.example/j/MARS42")
    expect(qr.size).toBeGreaterThanOrEqual(25)
    expect(renderQrSvg("https://gamebuilder.example/j/MARS42")).toContain("<svg")

    const hub = new MemoryTransportHub()
    let hostState = createWorldState({
      worldId: "w-cloud-1",
      name: "Shared Frontier",
      seed: "MARS-42",
      ownerActorId: "host",
      ownerName: "Host",
      inviteCode: "MARS42",
      starterTemplateId: "mars-42-frontier"
    })
    const hostNet = hub.createEndpoint("host")
    const guestNet = hub.createEndpoint("guest")
    let guestView = hostState

    hostNet.onMessage((env) => {
      const msg = env.payload as { type: string; command?: WorldCommand }
      if (msg.type === "Command" && msg.command) {
        hostState = applyWorldCommand(hostState, msg.command).state
        void Effect.runPromise(
          hostNet.send({
            channel: "broadcast",
            seq: env.seq + 1,
            senderId: "host",
            sentAtTick: hostState.tick,
            payload: { type: "SnapshotSync", snapshot: toWorldSnapshot(hostState) }
          })
        )
      }
    })
    guestNet.onMessage((env) => {
      const msg = env.payload as { type: string; snapshot?: unknown }
      if (msg.type === "SnapshotSync") guestView = fromWorldSnapshot(msg.snapshot)
    })

    hostState = joinOrResumePlayer(hostState, "guest", "Guest", "ed25519:guest", 1700000001000).state
    hub.dropPeer("guest")
    hostState = markPlayerConnectionState(hostState, "guest", false, true)
    expect(hostState.players["guest"]?.inReconnectHold).toBe(true)

    hub.restorePeer("guest")
    hostState = markPlayerConnectionState(hostState, "guest", true, false)

    await Effect.runPromise(
      guestNet.send({
        channel: "to:host",
        seq: 1,
        senderId: "guest",
        sentAtTick: 1,
        payload: {
          type: "Command",
          command: {
            kind: "PlacePiece",
            commandId: "gb1",
            actorId: "guest",
            actorName: "Guest",
            wallTimeMs: 1700000005000,
            pieceId: "guest-solar",
            pieceKind: "solar_panel",
            x: 4,
            z: -2
          } satisfies WorldCommand
        }
      })
    )

    expect(guestView.pieces["guest-solar"]?.ownerName).toBe("Guest")
    const zipBytes = encodeE3dWorldZip(toWorldSnapshot(hostState))
    const imported = fromWorldSnapshot(decodeE3dWorldZip(zipBytes))
    expect(computeWorldStateHash(imported)).toBe(computeWorldStateHash(hostState))
  })

  it("enforces protection, audit history, Co-Owner Ban + Undo Last 10m, and World Lock", () => {
    let state = createWorldState({
      worldId: "w-safe",
      name: "Safe Frontier",
      seed: "MARS-42",
      ownerActorId: "owner",
      ownerName: "Owner",
      inviteCode: "SAFE42",
      starterTemplateId: "mars-42-frontier",
      nowMs: 1700000000000
    })

    state = joinOrResumePlayer(state, "coowner", "CoOwner", "ed25519:co", 1700000001000).state
    state = joinOrResumePlayer(state, "griefer", "Griefer", "ed25519:gr", 1700000002000).state
    state = applyWorldCommand(state, {
      kind: "SetRole",
      commandId: "r1",
      actorId: "owner",
      actorName: "Owner",
      wallTimeMs: 1700000003000,
      targetActorId: "coowner",
      role: "co_owner"
    }).state

    state = applyWorldCommand(state, {
      kind: "PlacePiece",
      commandId: "k1",
      actorId: "coowner",
      actorName: "CoOwner",
      wallTimeMs: 1700000004000,
      pieceId: "co-hab",
      pieceKind: "hab_wall",
      x: -4,
      z: 2
    }).state

    const blocked = applyWorldCommand(state, {
      kind: "BreakPiece",
      commandId: "g1",
      actorId: "griefer",
      actorName: "Griefer",
      wallTimeMs: 1700000010000,
      pieceId: "co-hab"
    })
    expect(blocked.ok).toBe(false)
    expect(blocked.reason).toBe("Protected by CoOwner")

    state = applyWorldCommand(state, {
      kind: "PlacePiece",
      commandId: "g2",
      actorId: "griefer",
      actorName: "Griefer",
      wallTimeMs: 1700000011000,
      pieceId: "grief-1",
      pieceKind: "hab_wall",
      x: 1,
      z: 1
    }).state
    state = applyWorldCommand(state, {
      kind: "ChestTake",
      commandId: "g3",
      actorId: "griefer",
      actorName: "Griefer",
      wallTimeMs: 1700000012000,
      pieceId: "m42-chest-public",
      itemId: "battery_cell",
      qty: 3
    }).state

    const history = queryAuditLog(state, { targetId: "m42-chest-public" })
    expect(history[0]?.actorName).toBe("Griefer")

    const banRes = applyWorldCommand(state, {
      kind: "BanActor",
      commandId: "mod-1",
      actorId: "coowner",
      actorName: "CoOwner",
      wallTimeMs: 1700000020000,
      targetActorId: "griefer",
      reason: "Griefing",
      undoWindowMs: 10 * 60 * 1000
    })
    expect(banRes.ok).toBe(true)
    expect(banRes.undoCount).toBe(2)
    state = banRes.state
    expect(state.pieces["grief-1"]).toBeUndefined()
    expect(state.pieces["co-hab"]).toBeDefined()
    expect(state.chests["m42-chest-public"]?.items.find((i) => i.itemId === "battery_cell")?.qty).toBe(5)

    state = joinOrResumePlayer(state, "visitor", "Visitor", "ed25519:vis", 1700000025000).state
    const lockRes = applyWorldCommand(state, {
      kind: "SetAccessState",
      commandId: "lock-1",
      actorId: "owner",
      actorName: "Owner",
      wallTimeMs: 1700000030000,
      accessState: "locked",
      kickNonOwners: true
    })
    expect(lockRes.kickedActors).toEqual(["visitor"])
  })

  it("parses binary GLB utility bot, toggles Low-Grav Mars mod physics, fires !drop trigger, and enforces Streamer Safe Mode", async () => {
    let state = createWorldState({
      worldId: "w-solar",
      name: "Solar Starter",
      seed: "MARS-SOLAR-1",
      ownerActorId: "owner",
      ownerName: "Owner",
      inviteCode: "SOLAR1",
      starterTemplateId: "mars-solar-farm",
      nowMs: 1700000000000
    })

    const parsedBot = await Effect.runPromise(
      parseGlbToGeometryData(buildUtilityBotGlbBytes(), "/assets/bot.glb")
    )
    expect(parsedBot.triangleCount).toBeGreaterThan(100)

    const measureJump = (s: WorldSimState): number => {
      let sim = s
      let peak = sim.players["owner"]!.y
      for (let t = 1; t <= 45; t++) {
        sim = stepWorldTick(sim, t, 1 / 30, [
          { tick: t, actorId: "owner", seq: t, moveX: 0, moveZ: 0, jump: t === 1, yaw: 0, pitch: 0 }
        ])
        peak = Math.max(peak, sim.players["owner"]!.y)
      }
      return peak
    }

    const vanillaPeak = measureJump(state)
    state = applyWorldCommand(state, {
      kind: "SetModPack",
      commandId: "mod1",
      actorId: "owner",
      actorName: "Owner",
      wallTimeMs: 1700000005000,
      modPackId: "low-grav-mars"
    }).state
    expect(measureJump(state)).toBeGreaterThan(vanillaPeak * 2.5)

    const drop = applyWorldCommand(state, {
      kind: "TriggerStreamEvent",
      commandId: "d1",
      actorId: "stream:viewer",
      actorName: "Viewer",
      wallTimeMs: 1700000010000,
      source: "twitch",
      channel: "demo",
      sender: "Viewer",
      badge: "SUB",
      text: "!drop",
      trigger: "!drop"
    })
    expect(drop.ok).toBe(true)
    expect(drop.state.pieces["drop-d1"]?.kind).toBe("supply_crate")

    const audioRes = await Effect.runPromise(
      Effect.gen(function* () {
        const audio = yield* AudioEngine
        const okCue = yield* audio.play({ cue: "supply_drop", bus: "sfx", provenance: "procedural-synth" })
        const blocked = yield* audio.play({ cue: "third_party", bus: "music", provenance: "mod-unverified" })
        return { okCue, blocked }
      }).pipe(Effect.provide(HeadlessAudioLayer({ initialStreamerSafeMode: true })))
    )
    expect(audioRes.okCue.played).toBe(true)
    expect(audioRes.blocked.played).toBe(false)
  })
})
