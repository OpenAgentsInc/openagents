import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import WebSocket from "ws"
import { SeededRng, type InputFrame } from "@openagentsinc/effect-3d"
import {
  applyWorldCommand,
  createWorldState,
  joinOrResumePlayer,
  stepWorldTick,
  type PlayerState,
  type ServerWireMessage,
  type WorldCommand,
  type WorldSimState
} from "@openagentsinc/worlds"
import { createGameBuilderServer } from "../src/server/index.ts"
import {
  ClientPredictionEngine,
  OptimisticPieceTracker,
  RemoteInterpolationBuffer,
  lerpAngle,
  shortestAngleDelta
} from "../src/web/prediction.ts"

interface ScheduledPacket<T> {
  readonly deliverAtMs: number
  readonly payload: T
}

/**
 * Deterministic simulated network link supporting configurable RTT, jitter,
 * and packet loss without real timers or nondeterministic randomness.
 */
class SimulatedNetworkLink<T> {
  readonly oneWayBaseMs: number
  readonly jitterMs: number
  readonly packetLossRate: number

  private readonly rng: SeededRng
  private readonly queue: Array<ScheduledPacket<T>> = []
  sentCount = 0
  droppedCount = 0
  deliveredCount = 0

  constructor(options: {
    readonly seed: number
    readonly rttMs: number
    readonly jitterMs: number
    readonly packetLossRate: number
  }) {
    this.rng = new SeededRng(options.seed)
    this.oneWayBaseMs = options.rttMs / 2
    this.jitterMs = options.jitterMs
    this.packetLossRate = options.packetLossRate
  }

  send(nowMs: number, payload: T): boolean {
    this.sentCount += 1
    if (this.rng.nextFloat() < this.packetLossRate) {
      this.droppedCount += 1
      return false
    }
    const jitter = (this.rng.nextFloat() * 2 - 1) * this.jitterMs
    const delay = Math.max(1, this.oneWayBaseMs + jitter)
    this.queue.push({
      deliverAtMs: nowMs + delay,
      payload: structuredClone(payload)
    })
    return true
  }

  drain(nowMs: number): Array<T> {
    const ready: Array<ScheduledPacket<T>> = []
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (this.queue[i]!.deliverAtMs <= nowMs) {
        ready.push(this.queue[i]!)
        this.queue.splice(i, 1)
      }
    }
    ready.sort((a, b) => a.deliverAtMs - b.deliverAtMs)
    this.deliveredCount += ready.length
    return ready.map((r) => r.payload)
  }
}

const waitForWsMessage = (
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

describe("GameBuilder netcode: client prediction, server reconciliation, remote interpolation, and optimistic rollback", () => {
  it("delivers zero input lag and smooth reconciliation with zero permanent divergence under 150ms RTT, 25ms jitter, and 2% packet loss", () => {
    const hz = 30
    const fixedDt = 1 / hz
    const tickMs = 1000 / hz

    let serverWorld = createWorldState({
      worldId: "w-pred-1",
      name: "Prediction Frontier",
      seed: "MARS-42",
      ownerActorId: "player_a",
      ownerName: "PilotA",
      inviteCode: "PRED42",
      starterTemplateId: "mars-42-frontier",
      nowMs: 1700000000000
    })

    const initialPlayer = serverWorld.players["player_a"]!
    const clientEngine = new ClientPredictionEngine({
      maxBufferedInputs: 128,
      errorDecayRate: 14,
      snapThreshold: 4.0
    })
    clientEngine.reset(initialPlayer)

    // 150ms RTT (75ms each way), +/-25ms jitter, 2% packet loss
    const c2s = new SimulatedNetworkLink<InputFrame>({
      seed: 1448201,
      rttMs: 150,
      jitterMs: 25,
      packetLossRate: 0.02
    })
    const s2c = new SimulatedNetworkLink<{
      readonly tick: number
      readonly player: PlayerState
      readonly ackedSeq: number
    }>({
      seed: 1448202,
      rttMs: 150,
      jitterMs: 25,
      packetLossRate: 0.02
    })

    let seq = 0
    let serverLastAck = 0
    let maxVisualStepDelta = 0
    let prevVisual = clientEngine.getVisualState(initialPlayer)!
    let reconciliationCount = 0
    let maxCorrectionSeen = 0

    // Run 150 active input ticks (5s) + 45 settle ticks (1.5s)
    const activeTicks = 150
    const totalTicks = activeTicks + 45

    for (let t = 1; t <= totalTicks; t++) {
      const nowMs = t * tickMs

      // 1. Client samples local input and predicts IMMEDIATELY (0ms input lag)
      const isActive = t <= activeTicks
      const moveX = isActive ? (t < 50 ? 0.6 : t < 100 ? -0.4 : 0.2) : 0
      const moveZ = isActive ? (t < 80 ? -1 : -0.5) : 0
      const jump = isActive && (t === 1 || t === 45 || t === 95)
      const yaw = isActive ? Math.sin(t * 0.05) * 0.9 : prevVisual.yaw

      const currentLocal = clientEngine.getPredictedState() ?? initialPlayer
      const needsSend =
        isActive ||
        !currentLocal.grounded ||
        currentLocal.vx !== 0 ||
        currentLocal.vy !== 0 ||
        currentLocal.vz !== 0 ||
        t % 4 === 0

      if (needsSend) {
        const frame: InputFrame = {
          tick: t,
          actorId: "player_a",
          seq: ++seq,
          moveX,
          moveZ,
          jump,
          yaw,
          pitch: 0
        }
        const predicted = clientEngine.predictInput(serverWorld, currentLocal, frame, fixedDt)

        if (t === 1) {
          // Zero input lag: client moved immediately on tick 1 while server has received nothing
          expect(predicted.z).toBeLessThan(initialPlayer.z - 0.1)
          expect(predicted.y).toBeGreaterThan(initialPlayer.y + 0.1)
          expect(serverWorld.players["player_a"]!.z).toBe(initialPlayer.z)
          expect(serverWorld.players["player_a"]!.y).toBe(initialPlayer.y)
        }

        c2s.send(nowMs, frame)
      }

      // 2. Server receives delayed/jittered/possibly-lost client inputs
      const arrivedInputs = c2s
        .drain(nowMs)
        .filter((f) => f.seq > serverLastAck)
        .sort((a, b) => a.seq - b.seq)

      if (arrivedInputs.length > 0) {
        serverWorld = stepWorldTick(serverWorld, serverWorld.tick + 1, fixedDt, arrivedInputs)
        serverLastAck = Math.max(serverLastAck, arrivedInputs[arrivedInputs.length - 1]!.seq)
        s2c.send(nowMs, {
          tick: serverWorld.tick,
          player: serverWorld.players["player_a"]!,
          ackedSeq: serverLastAck
        })
      }

      // 3. Client receives authoritative server state and reconciles smoothly
      const arrivedStates = s2c.drain(nowMs)
      for (const pkt of arrivedStates) {
        const res = clientEngine.reconcile(serverWorld, pkt.player, pkt.ackedSeq)
        reconciliationCount += 1
        maxCorrectionSeen = Math.max(maxCorrectionSeen, res.correctionDistance)
        expect(res.snapped).toBe(false)
      }

      // 4. Render frame decays visual correction offset smoothly
      clientEngine.decayError(fixedDt)
      const visual = clientEngine.getVisualState(initialPlayer)!
      const frameDelta = Math.hypot(
        visual.x - prevVisual.x,
        visual.y - prevVisual.y,
        visual.z - prevVisual.z
      )
      maxVisualStepDelta = Math.max(maxVisualStepDelta, frameDelta)
      prevVisual = visual
    }

    // Confirm simulated network actually dropped packets and ran reconciliations
    expect(c2s.droppedCount + s2c.droppedCount).toBeGreaterThan(0)
    expect(reconciliationCount).toBeGreaterThan(50)
    // Visual motion stayed smooth across every frame (max step < 0.75m at 7.5m/s + jump impulse)
    expect(maxVisualStepDelta).toBeLessThan(0.75)
    // Small error corrections happened smoothly without snapping
    expect(maxCorrectionSeen).toBeLessThan(1.5)

    // After settle ticks: ZERO permanent state divergence from authoritative server!
    const finalAuthoritative = serverWorld.players["player_a"]!
    const finalPredicted = clientEngine.getPredictedState()!
    const finalVisual = clientEngine.getVisualState()!

    const simDivergence = Math.hypot(
      finalPredicted.x - finalAuthoritative.x,
      finalPredicted.y - finalAuthoritative.y,
      finalPredicted.z - finalAuthoritative.z
    )
    const visualDivergence = Math.hypot(
      finalVisual.x - finalAuthoritative.x,
      finalVisual.y - finalAuthoritative.y,
      finalVisual.z - finalAuthoritative.z
    )

    expect(simDivergence).toBeLessThan(1e-4)
    expect(visualDivergence).toBeLessThan(1e-3)
    expect(clientEngine.getErrorOffset()).toEqual({ x: 0, y: 0, z: 0, yaw: 0 })
    expect(finalAuthoritative.z).toBeLessThan(initialPlayer.z - 5)
  })

  it("smoothly interpolates remote players with 100ms render delay, shortest-arc yaw wrap, and bounded dead-reckoning", () => {
    const buffer = new RemoteInterpolationBuffer({
      renderDelayMs: 100,
      maxExtrapolationMs: 200
    })

    // Verify shortest-arc yaw wrap across the -PI/+PI seam
    expect(Math.abs(shortestAngleDelta(3.05, -3.05))).toBeLessThan(0.25)
    const midYaw = lerpAngle(3.05, -3.05, 0.5)
    expect(Math.abs(Math.abs(midYaw) - Math.PI)).toBeLessThan(0.05)

    let world = createWorldState({
      worldId: "w-interp-1",
      name: "Interp Frontier",
      seed: "MARS-42",
      ownerActorId: "host",
      ownerName: "Host",
      inviteCode: "INTP42",
      nowMs: 1700000000000
    })
    world = joinOrResumePlayer(world, "remote_b", "PilotB", "ed25519:pilotb", 1700000001000).state

    const link = new SimulatedNetworkLink<{ readonly tick: number; readonly player: PlayerState }>({
      seed: 1448203,
      rttMs: 150,
      jitterMs: 25,
      packetLossRate: 0.02
    })

    const fixedDt = 1 / 30
    const tickMs = 1000 / 30

    // Simulate 60 server ticks (2 seconds) of remote player moving & rotating across PI seam
    for (let t = 1; t <= 60; t++) {
      const nowMs = t * tickMs
      const yaw = t < 30 ? 2.9 + t * 0.015 : -3.1 + (t - 30) * 0.015
      world = stepWorldTick(world, t, fixedDt, [
        { tick: t, actorId: "remote_b", seq: t, moveX: 0.5, moveZ: -1, jump: false, yaw, pitch: 0 }
      ])
      link.send(nowMs, { tick: t, player: world.players["remote_b"]! })

      for (const pkt of link.drain(nowMs)) {
        buffer.pushSnapshot(pkt.player, nowMs, pkt.tick)
      }
    }

    // Flush remaining in-flight snapshots up to t = 2300ms and sample at 60Hz render cadence
    const sampledPositions: Array<PlayerState> = []
    for (let nowMs = 300; nowMs <= 2100; nowMs += 16.67) {
      for (const pkt of link.drain(nowMs)) {
        buffer.pushSnapshot(pkt.player, nowMs, pkt.tick)
      }
      const s = buffer.sample("remote_b", nowMs)
      if (s) sampledPositions.push(s)
    }

    expect(sampledPositions.length).toBeGreaterThan(80)
    let maxFrameStep = 0
    let totalDistance = 0
    for (let i = 1; i < sampledPositions.length; i++) {
      const a = sampledPositions[i - 1]!
      const b = sampledPositions[i]!
      const step = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z)
      maxFrameStep = Math.max(maxFrameStep, step)
      totalDistance += step
    }

    // Smooth continuous interpolation (no large jumps, substantial smooth travel)
    expect(totalDistance).toBeGreaterThan(5)
    expect(maxFrameStep).toBeLessThan(0.45)

    // Bounded dead-reckoning clamp: advancing far past last snapshot clamps at maxExtrapolationMs (200ms)
    const at200Past = buffer.sample("remote_b", 2600)!
    const at2000Past = buffer.sample("remote_b", 4400)!
    expect(Math.hypot(at2000Past.x - at200Past.x, at2000Past.z - at200Past.z)).toBeLessThan(1e-6)
  })

  it("reflects optimistic PlacePiece/BreakPiece immediately and rolls back cleanly on server rejection", () => {
    let authWorld: WorldSimState = createWorldState({
      worldId: "w-opt-1",
      name: "Protected Outpost",
      seed: "MARS-42",
      ownerActorId: "owner",
      ownerName: "Owner",
      inviteCode: "OPT420",
      starterTemplateId: "mars-42-frontier",
      nowMs: 1700000000000
    })
    authWorld = joinOrResumePlayer(
      authWorld,
      "builder",
      "Builder",
      "ed25519:builder",
      1700000001000
    ).state

    // Owner creates a protected claim around (0, 0) and places an owner-protected wall at (1, 1)
    authWorld = applyWorldCommand(authWorld, {
      kind: "CreateClaim",
      commandId: "claim-1",
      actorId: "owner",
      actorName: "Owner",
      wallTimeMs: 1700000002000,
      claimId: "safe-zone",
      label: "Owner Safe Zone",
      x0: -5,
      y0: -10,
      z0: -5,
      x1: 5,
      y1: 20,
      z1: 5,
      noBreak: true,
      noPlace: true,
      noChestLoot: true,
      allowedActors: []
    }).state
    authWorld = applyWorldCommand(authWorld, {
      kind: "PlacePiece",
      commandId: "owner-wall-cmd",
      actorId: "owner",
      actorName: "Owner",
      wallTimeMs: 1700000003000,
      pieceId: "owner-wall",
      pieceKind: "hab_wall",
      x: 1,
      z: 1
    }).state

    const tracker = new OptimisticPieceTracker()

    // 1. Optimistic PlacePiece inside protected zone -> visible immediately, then rolled back on reject
    const blockedPlaceCmd: Extract<WorldCommand, { kind: "PlacePiece" }> = {
      kind: "PlacePiece",
      commandId: "cmd-blocked-place",
      actorId: "builder",
      actorName: "Builder",
      wallTimeMs: 1700000004000,
      pieceId: "opt-solar-1",
      pieceKind: "solar_panel",
      x: 2,
      z: 2
    }
    tracker.trackPlace(authWorld, blockedPlaceCmd)
    const projectedAfterPlace = tracker.applyToWorld(authWorld)
    expect(projectedAfterPlace.pieces["opt-solar-1"]).toBeDefined()
    expect(tracker.getPendingPieceIds().has("opt-solar-1")).toBe(true)

    const placeOutcome = applyWorldCommand(authWorld, blockedPlaceCmd)
    expect(placeOutcome.ok).toBe(false)
    const placeRes = tracker.resolveCommand(blockedPlaceCmd.commandId, placeOutcome.ok)
    expect(placeRes.resolved).toBe(true)
    expect(placeRes.rolledBack).toBe(true)

    const rolledBackPlaceWorld = tracker.applyToWorld(authWorld)
    expect(rolledBackPlaceWorld.pieces["opt-solar-1"]).toBeUndefined()
    expect(tracker.getPendingCount()).toBe(0)

    // 2. Optimistic BreakPiece on owner-protected wall -> disappears immediately, restored on reject
    const blockedBreakCmd: Extract<WorldCommand, { kind: "BreakPiece" }> = {
      kind: "BreakPiece",
      commandId: "cmd-blocked-break",
      actorId: "builder",
      actorName: "Builder",
      wallTimeMs: 1700000005000,
      pieceId: "owner-wall"
    }
    expect(tracker.trackBreak(authWorld, blockedBreakCmd)).toBe(true)
    const projectedAfterBreak = tracker.applyToWorld(authWorld)
    expect(projectedAfterBreak.pieces["owner-wall"]).toBeUndefined()

    const breakOutcome = applyWorldCommand(authWorld, blockedBreakCmd)
    expect(breakOutcome.ok).toBe(false)
    const breakRes = tracker.resolveCommand(blockedBreakCmd.commandId, breakOutcome.ok)
    expect(breakRes.resolved).toBe(true)
    expect(breakRes.rolledBack).toBe(true)

    const rolledBackBreakWorld = tracker.applyToWorld(authWorld)
    expect(rolledBackBreakWorld.pieces["owner-wall"]).toEqual(authWorld.pieces["owner-wall"])

    // 3. Optimistic PlacePiece outside protected zone -> accepted, stays visible through SnapshotSync
    const allowedPlaceCmd: Extract<WorldCommand, { kind: "PlacePiece" }> = {
      kind: "PlacePiece",
      commandId: "cmd-ok-place",
      actorId: "builder",
      actorName: "Builder",
      wallTimeMs: 1700000006000,
      pieceId: "opt-chest-ok",
      pieceKind: "chest",
      x: 10,
      z: 10
    }
    tracker.trackPlace(authWorld, allowedPlaceCmd)
    expect(tracker.applyToWorld(authWorld).pieces["opt-chest-ok"]).toBeDefined()
    expect(tracker.applyToWorld(authWorld).chests["opt-chest-ok"]).toBeDefined()

    const okOutcome = applyWorldCommand(authWorld, allowedPlaceCmd)
    expect(okOutcome.ok).toBe(true)
    const okRes = tracker.resolveCommand(allowedPlaceCmd.commandId, true)
    expect(okRes.rolledBack).toBe(false)

    // Even before SnapshotSync updates authWorld, piece stays visible (zero flicker)
    expect(tracker.applyToWorld(authWorld).pieces["opt-chest-ok"]).toBeDefined()

    // Once SnapshotSync arrives, authoritative state owns the piece cleanly
    authWorld = okOutcome.state
    tracker.reconcileWithAuthoritative(authWorld.pieces)
    expect(tracker.getPendingCount()).toBe(0)
    expect(tracker.applyToWorld(authWorld).pieces["opt-chest-ok"]).toBeDefined()
  })

  it("populates ackedSeqByActor and lastProcessedSeq on live WebSocket PlayerStates from WorldManager", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-pred-ws-"))
    const srv = await createGameBuilderServer({
      port: 0,
      host: "127.0.0.1",
      gcsLocalDir: tmpDir,
      idleFlushMs: 60_000
    })

    try {
      const createRes = await fetch(`${srv.url}/api/worlds`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Live Ack World",
          seed: "MARS-42",
          ownerActorId: "pilot",
          ownerName: "Pilot",
          starterTemplateId: "mars-42-frontier"
        })
      })
      expect(createRes.status).toBe(200)
      const created = (await createRes.json()) as { worldId: string }

      const wsUrl = srv.url.replace("http://", "ws://") + `/ws/${created.worldId}`
      const ws = new WebSocket(wsUrl)
      await new Promise<void>((r) => ws.once("open", () => r()))

      const welcomeP = waitForWsMessage(ws, (m) => m.type === "Welcome")
      ws.send(
        JSON.stringify({
          type: "Hello",
          worldId: created.worldId,
          actorId: "pilot",
          displayName: "Pilot",
          pubKey: "ed25519:pilot"
        })
      )
      const welcome = (await welcomeP) as Extract<ServerWireMessage, { type: "Welcome" }>
      const world = createWorldState({
        worldId: created.worldId,
        name: "Live Ack World",
        seed: "MARS-42",
        ownerActorId: "pilot",
        ownerName: "Pilot",
        inviteCode: welcome.snapshot.manifest.inviteCode,
        starterTemplateId: "mars-42-frontier"
      })
      const startPlayer = welcome.snapshot.players.find((p) => p.actorId === "pilot")!

      const engine = new ClientPredictionEngine()
      engine.reset(startPlayer)

      const ackP = waitForWsMessage(
        ws,
        (m) => m.type === "PlayerStates" && (m.ackedSeqByActor?.["pilot"] ?? 0) >= 3
      )

      let cur = startPlayer
      for (let seq = 1; seq <= 3; seq++) {
        const frame: InputFrame = {
          tick: seq,
          actorId: "pilot",
          seq,
          moveX: 0,
          moveZ: -1,
          jump: false,
          yaw: 0,
          pitch: 0
        }
        cur = engine.predictInput(world, cur, frame, 1 / 30)
        ws.send(JSON.stringify({ type: "Input", frame }))
      }

      const statesMsg = (await ackP) as Extract<ServerWireMessage, { type: "PlayerStates" }>
      expect(statesMsg.ackedSeqByActor?.["pilot"]).toBe(3)
      const authPilot = statesMsg.players.find((p) => p.actorId === "pilot")!
      expect(authPilot.lastProcessedSeq).toBe(3)

      const reconciled = engine.reconcile(world, authPilot, statesMsg.ackedSeqByActor?.["pilot"])
      expect(reconciled.replayedInputs).toBe(0)
      expect(reconciled.correctionDistance).toBeLessThan(1e-4)

      ws.close()
    } finally {
      await srv.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
