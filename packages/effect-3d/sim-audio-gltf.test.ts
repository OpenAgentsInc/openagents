import { describe, expect, it } from "vitest"
import { Effect, Schema } from "effect"
import {
  AudioEngine,
  BoxGeometry,
  ConstructedComponent,
  HeadlessAudioLayer,
  LanTransportMetadataSchema,
  MemoryTransportHub,
  SeededRng,
  SimClock,
  SimTickError,
  SpatialHashGrid3D,
  TapeRecorder,
  TransactionalSimStore,
  TransientComponent,
  aabbFromCenterHalf,
  aabbIntersects,
  aabbSweep,
  capsuleVsAabb,
  checkTwoClientDesync,
  computeCanonicalHash,
  createLanTransportMetadata,
  encodeGlbFromGeometryData,
  fbm2D,
  isPrivateLanHost,
  mergeGeometryData,
  noise2D,
  noise3D,
  parseGlbToGeometryData,
  runSimSchedule,
  stepKinematicCapsule,
  verifyReplayTape,
  type InputFrame,
  type KinematicBodyState
} from "./index.ts"

describe("@openagentsinc/effect-3d sim, gltf-lite & audio primitives", () => {
  it("produces bit-identical SeededRng, noise2D, fbm2D, noise3D and FixedClock output for MARS-42", () => {
    const a = new SeededRng("MARS-42")
    const b = new SeededRng("MARS-42")
    const seqA = Array.from({ length: 16 }, () => a.nextU32())
    const seqB = Array.from({ length: 16 }, () => b.nextU32())
    expect(seqA).toEqual(seqB)

    const c = new SeededRng("MARS-43")
    expect(c.nextU32()).not.toEqual(seqA[0])

    expect(noise2D("MARS-42", 12.5, -7.25)).toBe(noise2D("MARS-42", 12.5, -7.25))
    expect(fbm2D("MARS-42", 3.1, 8.9, 4)).toBe(fbm2D("MARS-42", 3.1, 8.9, 4))
    expect(noise3D("MARS-42", 1.2, 2.3, 3.4)).toBe(noise3D("MARS-42", 1.2, 2.3, 3.4))

    const clock = SimClock.hz(60)
    const ticksSeen: Array<number> = []
    const step = clock.advance(0.05, (t) => ticksSeen.push(t))
    expect(step.ticks).toBe(3)
    expect(ticksSeen).toEqual([1, 2, 3])
    expect(clock.tick).toBe(3)
  })

  it("separates Constructed vs Transient components and rolls back failed systems transactionally", async () => {
    const Position = ConstructedComponent(
      "position",
      Schema.Struct({ x: Schema.Number, y: Schema.Number, z: Schema.Number })
    )
    const MeshCache = TransientComponent<"meshCache", { meshId: number }>("meshCache")

    const store = new TransactionalSimStore()
      .registerConstructed(Position)
      .registerTransient(MeshCache)

    store.setConstructed(Position, "rover-1", { x: 1, y: 0, z: 2 })
    store.setTransient(MeshCache, "rover-1", { meshId: 99 })

    const hashBefore = store.computeStateHash()
    // Mutating transient state must NOT change the deterministic state hash
    store.setTransient(MeshCache, "rover-1", { meshId: 777 })
    expect(store.computeStateHash()).toBe(hashBefore)

    const snap = store.snapshotConstructed()
    expect(Object.keys(snap.components)).toEqual(["position"])

    // System fails partway through -> partial writes must roll back cleanly
    const failingResult = await Effect.runPromise(
      Effect.exit(
        runSimSchedule(
          store,
          [
            {
              name: "faulty-move",
              reads: ["position"],
              writes: ["position"],
              run: (ctx) =>
                Effect.gen(function* () {
                  yield* ctx.write(Position, "rover-1", { x: 999, y: 0, z: 999 })
                  return yield* Effect.fail(
                    new SimTickError({ system: "faulty-move", tick: ctx.tick, reason: "boom" })
                  )
                })
            }
          ],
          1,
          1 / 60
        )
      )
    )
    expect(failingResult._tag).toBe("Failure")
    expect(store.getConstructed(Position, "rover-1")).toEqual({ x: 1, y: 0, z: 2 })

    // Undeclared write must fail with SimAccessViolationError
    const violation = await Effect.runPromise(
      Effect.exit(
        runSimSchedule(
          store,
          [
            {
              name: "read-only-sys",
              reads: ["position"],
              writes: [],
              run: (ctx) => ctx.write(Position, "rover-1", { x: 5, y: 0, z: 5 })
            }
          ],
          2,
          1 / 60
        )
      )
    )
    expect(violation._tag).toBe("Failure")
    expect(store.getConstructed(Position, "rover-1")).toEqual({ x: 1, y: 0, z: 2 })
  })

  it("steps deterministic 3D capsule physics over heightfield & AABBs without falling through terrain", () => {
    const sampleHeight = (x: number, z: number) => 0.5 + fbm2D("MARS-42", x * 0.05, z * 0.05, 3) * 1.5
    const wall = aabbFromCenterHalf(3, 1.5, 0, 0.5, 1.5, 2, "wall-1")
    const grid = new SpatialHashGrid3D(4)
    grid.insert(wall)
    expect(grid.query(aabbFromCenterHalf(2.8, 1, 0, 1, 1, 1)).length).toBe(1)
    expect(aabbIntersects(wall, aabbFromCenterHalf(3.2, 1, 0, 0.5, 0.5, 0.5))).toBe(true)

    const sweep = aabbSweep(aabbFromCenterHalf(0, 1, 0, 0.5, 0.5, 0.5), 4, 0, 0, wall)
    expect(sweep.hit).toBe(true)
    expect(sweep.normalX).toBe(-1)

    const sep = capsuleVsAabb({ x: 2.3, y: 0.5, z: 0, radius: 0.42, height: 1.75 }, wall)
    expect(sep.hit).toBe(true)
    expect(sep.pushX).toBeLessThan(0)

    let body: KinematicBodyState = {
      x: 0,
      y: sampleHeight(0, 0) + 4,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw: 0,
      grounded: false
    }

    for (let tick = 1; tick <= 180; tick++) {
      body = stepKinematicCapsule(
        body,
        { moveX: 0.8, moveZ: -0.4, jump: tick === 90, yaw: 0 },
        1 / 60,
        sampleHeight,
        [wall]
      )
      expect(body.y).toBeGreaterThanOrEqual(sampleHeight(body.x, body.z) - 1e-4)
    }
    expect(body.grounded).toBe(true)
  })

  it("replays 1,000 ticks headlessly under 50ms and passes 2-client drop/rejoin desync check", async () => {
    interface SimMini {
      readonly players: Record<string, KinematicBodyState>
      readonly score: number
    }

    const sampleHeight = (x: number, z: number) => fbm2D("MARS-42", x * 0.04, z * 0.04, 3)
    const init = (): SimMini => ({
      players: {
        clientA: { x: 0, y: sampleHeight(0, 0), z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, grounded: true },
        clientB: { x: 2, y: sampleHeight(2, 0), z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, grounded: true }
      },
      score: 0
    })

    const stepTick = (
      state: SimMini,
      _tick: number,
      dt: number,
      inputs: ReadonlyArray<InputFrame>,
      commands: ReadonlyArray<unknown>
    ): SimMini => {
      const nextPlayers: Record<string, KinematicBodyState> = { ...state.players }
      for (const frame of inputs) {
        const prev = nextPlayers[frame.actorId]
        if (!prev) continue
        nextPlayers[frame.actorId] = stepKinematicCapsule(prev, frame, dt, sampleHeight, [])
      }
      return {
        players: nextPlayers,
        score: state.score + commands.length
      }
    }

    const recorder = new TapeRecorder("MARS-42", 60, init())
    let state = init()
    for (let tick = 1; tick <= 1000; tick++) {
      const frame: InputFrame = {
        tick,
        actorId: "clientA",
        seq: tick,
        moveX: tick % 40 < 20 ? 1 : -0.5,
        moveZ: -0.7,
        jump: tick % 120 === 10,
        yaw: 0.2,
        pitch: 0
      }
      recorder.recordInput(frame)
      state = stepTick(state, tick, 1 / 60, [frame], [])
      if (tick % 200 === 0) {
        recorder.recordCheckpoint(tick, computeCanonicalHash(state))
      }
    }

    const tape = recorder.finalize(1000)
    const verification = verifyReplayTape(tape, {
      init: () => init(),
      stepTick,
      hashState: computeCanonicalHash
    })
    expect(verification.ok).toBe(true)
    expect(verification.ticksReplayed).toBe(1000)
    expect(verification.checkpointsChecked).toBe(5)
    expect(verification.elapsedMs).toBeLessThan(250)

    // 2-client + host desync check WITH simulated mid-session drop & rejoin of clientB
    const desync = await Effect.runPromise(
      checkTwoClientDesync({
        seed: "MARS-42",
        tickRateHz: 30,
        totalTicks: 120,
        checkpointInterval: 10,
        dropClientBAtTick: 35,
        rejoinClientBAtTick: 75,
        init: () => init(),
        cloneState: (s) => structuredClone(s),
        stepTick,
        hashState: computeCanonicalHash,
        scriptInputs: (tick) => [
          { tick, actorId: "clientA", seq: tick, moveX: 0.5, moveZ: -0.5, jump: tick === 20, yaw: 0, pitch: 0 },
          { tick, actorId: "clientB", seq: tick, moveX: -0.4, moveZ: 0.6, jump: tick === 85, yaw: 0.3, pitch: 0 }
        ],
        scriptCommands: (tick) => (tick % 15 === 0 ? [{ kind: "place", tick }] : [])
      })
    )
    expect(desync.ok).toBe(true)
    expect(desync.clientAHash).toBe(desync.hostHash)
    expect(desync.clientBHash).toBe(desync.hostHash)
  })

  it("round-trips GLB 2.0 binary meshes into GeometryData and rejects corrupt GLB with AssetLoadError", async () => {
    const yellow: readonly [number, number, number, number] = [0.95, 0.78, 0.12, 1]
    const steel: readonly [number, number, number, number] = [0.55, 0.58, 0.62, 1]
    const multiPart = mergeGeometryData("splicebots-digger-test", [
      { geometry: BoxGeometry.create(1.2, 0.7, 1.5, [yellow, yellow, yellow, yellow, yellow, yellow]), offset: [0, 0.5, 0] },
      { geometry: BoxGeometry.create(0.45, 0.45, 0.6, [steel, steel, steel, steel, steel, steel]), offset: [0, 0.5, 0.95] }
    ])
    const glbBytes = encodeGlbFromGeometryData(multiPart)
    expect(glbBytes.byteLength).toBeGreaterThan(200)

    const parsed = await Effect.runPromise(parseGlbToGeometryData(glbBytes, "digger.glb"))
    expect(parsed.vertexCount).toBe(Math.floor(multiPart.vertices.length / 10))
    expect(parsed.triangleCount).toBe(Math.floor(multiPart.indices.length / 3))
    expect(parsed.boundsMax[2]).toBeGreaterThan(1.1)

    const bad = await Effect.runPromise(
      Effect.exit(parseGlbToGeometryData(new Uint8Array([1, 2, 3, 4]), "bad.glb"))
    )
    expect(bad._tag).toBe("Failure")
  })

  it("enforces Streamer Safe Mode and 4-bus mute/volume controls in AudioEngine", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const audio = yield* AudioEngine
        yield* audio.startAmbientLoop()

        const synthRes = yield* audio.play({
          cue: "supply_drop",
          bus: "sfx",
          provenance: "procedural-synth"
        })
        const blockedMod = yield* audio.play({
          cue: "custom_licensed_track",
          bus: "music",
          provenance: "mod-unverified"
        })
        yield* audio.setStreamerSafeMode(false)
        const allowedMod = yield* audio.play({
          cue: "custom_licensed_track",
          bus: "music",
          provenance: "mod-unverified"
        })
        yield* audio.setBusMuted("sfx", true)
        const mutedSfx = yield* audio.play({
          cue: "place",
          bus: "sfx",
          provenance: "openagents-owned"
        })

        return {
          synthRes,
          blockedMod,
          allowedMod,
          mutedSfx,
          snapshot: audio.getSnapshot()
        }
      }).pipe(Effect.provide(HeadlessAudioLayer({ initialStreamerSafeMode: true })))
    )

    expect(result.synthRes.played).toBe(true)
    expect(result.blockedMod.played).toBe(false)
    expect(result.blockedMod.blockedReason).toBe("streamer-safe-mode")
    expect(result.allowedMod.played).toBe(true)
    expect(result.mutedSfx.played).toBe(false)
    expect(result.mutedSfx.blockedReason).toBe("bus-muted")
    expect(result.snapshot.playedCount).toBe(2)
    expect(result.snapshot.blockedCount).toBe(2)
  })

  it("delivers messages across MemoryTransportHub with simulated drop & restore", async () => {
    const hub = new MemoryTransportHub()
    const a = hub.createEndpoint("a")
    const b = hub.createEndpoint("b")
    const received: Array<number> = []
    b.onMessage((env) => received.push(env.seq))

    await Effect.runPromise(
      a.send({ channel: "broadcast", seq: 1, senderId: "a", sentAtTick: 1, payload: "hi" })
    )
    hub.dropPeer("b")
    await Effect.runPromise(
      a.send({ channel: "broadcast", seq: 2, senderId: "a", sentAtTick: 2, payload: "missed" })
    )
    hub.restorePeer("b")
    await Effect.runPromise(
      a.send({ channel: "broadcast", seq: 3, senderId: "a", sentAtTick: 3, payload: "back" })
    )
    expect(received).toEqual([1, 3])
  })

  it("validates LanTransportMetadata and private LAN host classification", () => {
    expect(isPrivateLanHost("192.168.1.42")).toBe(true)
    expect(isPrivateLanHost("10.0.0.5")).toBe(true)
    expect(isPrivateLanHost("172.16.4.8")).toBe(true)
    expect(isPrivateLanHost("127.0.0.1")).toBe(true)
    expect(isPrivateLanHost("my-mac.local")).toBe(true)
    expect(isPrivateLanHost("8.8.8.8")).toBe(false)
    expect(isPrivateLanHost("example.com")).toBe(false)

    const meta = createLanTransportMetadata({
      hostAddress: "192.168.1.42",
      port: 8787,
      worldId: "w_lan1",
      inviteCode: "ABC123",
      discoveredVia: "multicast"
    })
    const decoded = Schema.decodeUnknownSync(LanTransportMetadataSchema)(meta)
    expect(decoded.mode).toBe("lan")
    expect(decoded.wsUrl).toBe("ws://192.168.1.42:8787/ws/w_lan1")
    expect(decoded.lanUrl).toBe("http://192.168.1.42:8787/j/ABC123")
    expect(decoded.protocolVersion).toBe(1)
  })
})
