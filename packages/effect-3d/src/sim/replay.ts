/**
 * Deterministic InputFrame tape recorder, headless replay verifier,
 * and 2-client + authoritative host desync checker over `MemoryTransportHub`.
 */

import { Effect, Schema } from "effect"
import { InputFrameSchema, type InputFrame } from "./schema-world.ts"
import { MemoryTransportHub, type NetEnvelope } from "./net.ts"

export const ReplayCheckpointSchema = Schema.Struct({
  tick: Schema.Number,
  stateHash: Schema.String
})
export type ReplayCheckpoint = typeof ReplayCheckpointSchema.Type

export const ReplayTapeSchema = Schema.Struct({
  version: Schema.Number,
  seed: Schema.String,
  tickRateHz: Schema.Number,
  totalTicks: Schema.Number,
  initialState: Schema.Unknown,
  inputs: Schema.Array(InputFrameSchema),
  commands: Schema.Array(Schema.Unknown),
  checkpoints: Schema.Array(ReplayCheckpointSchema)
})
export type ReplayTape = typeof ReplayTapeSchema.Type

export class TapeRecorder {
  readonly seed: string
  readonly tickRateHz: number
  readonly initialState: unknown
  private readonly inputs: Array<InputFrame> = []
  private readonly commands: Array<unknown> = []
  private readonly checkpoints: Array<ReplayCheckpoint> = []
  private totalTicks = 0

  constructor(seed: string, tickRateHz: number, initialState: unknown) {
    this.seed = seed
    this.tickRateHz = tickRateHz
    this.initialState = structuredClone(initialState)
  }

  recordInput(frame: InputFrame): void {
    this.inputs.push(Schema.decodeUnknownSync(InputFrameSchema)(frame))
    if (frame.tick > this.totalTicks) this.totalTicks = frame.tick
  }

  recordCommand(command: unknown, tick: number): void {
    this.commands.push(structuredClone(command))
    if (tick > this.totalTicks) this.totalTicks = tick
  }

  recordCheckpoint(tick: number, stateHash: string): void {
    this.checkpoints.push({ tick, stateHash })
    if (tick > this.totalTicks) this.totalTicks = tick
  }

  finalize(totalTicks?: number): ReplayTape {
    return Schema.decodeUnknownSync(ReplayTapeSchema)({
      version: 1,
      seed: this.seed,
      tickRateHz: this.tickRateHz,
      totalTicks: totalTicks ?? this.totalTicks,
      initialState: this.initialState,
      inputs: this.inputs,
      commands: this.commands,
      checkpoints: this.checkpoints
    })
  }
}

export interface ReplayMismatch {
  readonly tick: number
  readonly expectedHash: string
  readonly actualHash: string
}

export interface ReplayVerificationResult {
  readonly ok: boolean
  readonly ticksReplayed: number
  readonly checkpointsChecked: number
  readonly mismatches: ReadonlyArray<ReplayMismatch>
  readonly finalHash: string
  readonly elapsedMs: number
}

export interface ReplayStepper<S> {
  readonly init: (seed: string, initialState: unknown) => S
  readonly stepTick: (
    state: S,
    tick: number,
    dt: number,
    inputs: ReadonlyArray<InputFrame>,
    commands: ReadonlyArray<unknown>
  ) => S
  readonly hashState: (state: S) => string
  readonly getCommandTick?: ((command: unknown) => number) | undefined
}

/**
 * Replays a recorded `ReplayTape` headlessly from tick 1..totalTicks and checks
 * every recorded state-hash checkpoint.
 */
export const verifyReplayTape = <S>(
  rawTape: unknown,
  stepper: ReplayStepper<S>
): ReplayVerificationResult => {
  const start = typeof performance !== "undefined" ? performance.now() : 0
  const tape = Schema.decodeUnknownSync(ReplayTapeSchema)(rawTape)

  const inputsByTick = new Map<number, Array<InputFrame>>()
  for (const frame of tape.inputs) {
    let list = inputsByTick.get(frame.tick)
    if (!list) {
      list = []
      inputsByTick.set(frame.tick, list)
    }
    list.push(frame)
  }

  const commandsByTick = new Map<number, Array<unknown>>()
  const getCmdTick =
    stepper.getCommandTick ??
    ((cmd: unknown) =>
      typeof cmd === "object" && cmd !== null && "tick" in cmd && typeof (cmd as { tick: unknown }).tick === "number"
        ? (cmd as { tick: number }).tick
        : 0)

  for (const cmd of tape.commands) {
    const t = getCmdTick(cmd)
    let list = commandsByTick.get(t)
    if (!list) {
      list = []
      commandsByTick.set(t, list)
    }
    list.push(cmd)
  }

  const checkpointsByTick = new Map<number, string>()
  for (const cp of tape.checkpoints) {
    checkpointsByTick.set(cp.tick, cp.stateHash)
  }

  let state = stepper.init(tape.seed, tape.initialState)
  const dt = 1 / tape.tickRateHz
  const mismatches: Array<ReplayMismatch> = []
  let checkpointsChecked = 0

  for (let tick = 1; tick <= tape.totalTicks; tick++) {
    const tickInputs = inputsByTick.get(tick) ?? []
    const tickCommands = commandsByTick.get(tick) ?? []
    state = stepper.stepTick(state, tick, dt, tickInputs, tickCommands)

    const expected = checkpointsByTick.get(tick)
    if (expected !== undefined) {
      checkpointsChecked += 1
      const actual = stepper.hashState(state)
      if (actual !== expected) {
        mismatches.push({ tick, expectedHash: expected, actualHash: actual })
      }
    }
  }

  const finalHash = stepper.hashState(state)
  const end = typeof performance !== "undefined" ? performance.now() : start
  return {
    ok: mismatches.length === 0,
    ticksReplayed: tape.totalTicks,
    checkpointsChecked,
    mismatches,
    finalHash,
    elapsedMs: Math.max(0, end - start)
  }
}

// ---- 2-Client + Authoritative Host Desync Checker ----

export interface DesyncCheckOptions<S> {
  readonly seed: string
  readonly tickRateHz?: number | undefined
  readonly totalTicks: number
  readonly checkpointInterval?: number | undefined
  readonly dropClientBAtTick?: number | undefined
  readonly rejoinClientBAtTick?: number | undefined
  readonly init: (seed: string) => S
  readonly cloneState: (state: S) => S
  readonly stepTick: (
    state: S,
    tick: number,
    dt: number,
    inputs: ReadonlyArray<InputFrame>,
    commands: ReadonlyArray<unknown>
  ) => S
  readonly hashState: (state: S) => string
  readonly scriptInputs?: ((tick: number) => ReadonlyArray<InputFrame>) | undefined
  readonly scriptCommands?: ((tick: number) => ReadonlyArray<unknown>) | undefined
}

export interface DesyncCheckResult {
  readonly ok: boolean
  readonly ticksSimulated: number
  readonly hostHash: string
  readonly clientAHash: string
  readonly clientBHash: string
  readonly mismatches: ReadonlyArray<{
    readonly tick: number
    readonly peer: "clientA" | "clientB"
    readonly hostHash: string
    readonly peerHash: string
  }>
}

/**
 * Runs an authoritative host + 2 simulated clients (`clientA`, `clientB`) over
 * `MemoryTransportHub`, optionally dropping & rejoining `clientB` mid-session to prove
 * snapshot catch-up and zero state-hash divergence.
 */
export const checkTwoClientDesync = <S>(
  options: DesyncCheckOptions<S>
): Effect.Effect<DesyncCheckResult> =>
  Effect.gen(function* () {
    const hub = new MemoryTransportHub()
    const hostNet = hub.createEndpoint("host")
    const clientANet = hub.createEndpoint("clientA")
    const clientBNet = hub.createEndpoint("clientB")

    const hz = options.tickRateHz ?? 30
    const dt = 1 / hz
    const checkpointEvery = Math.max(1, options.checkpointInterval ?? 10)

    let hostState = options.init(options.seed)
    let clientAState = options.init(options.seed)
    let clientBState = options.init(options.seed)

    const hostInboxInputs: Array<InputFrame> = []
    const hostInboxCommands: Array<unknown> = []

    interface TickBroadcast {
      readonly kind: "tick"
      readonly tick: number
      readonly inputs: ReadonlyArray<InputFrame>
      readonly commands: ReadonlyArray<unknown>
    }
    interface ResyncBroadcast {
      readonly kind: "resync"
      readonly tick: number
      readonly snapshot: S
    }

    hostNet.onMessage((env: NetEnvelope) => {
      const msg = env.payload as { kind?: string; data?: unknown }
      if (msg.kind === "input") hostInboxInputs.push(msg.data as InputFrame)
      if (msg.kind === "command") hostInboxCommands.push(msg.data)
    })

    const applyClientMessage = (
      current: S,
      env: NetEnvelope
    ): S => {
      const payload = env.payload as TickBroadcast | ResyncBroadcast
      if (payload.kind === "resync") {
        return options.cloneState(payload.snapshot)
      }
      if (payload.kind === "tick") {
        return options.stepTick(current, payload.tick, dt, payload.inputs, payload.commands)
      }
      return current
    }

    clientANet.onMessage((env) => {
      clientAState = applyClientMessage(clientAState, env)
    })
    clientBNet.onMessage((env) => {
      clientBState = applyClientMessage(clientBState, env)
    })

    const mismatches: Array<{
      readonly tick: number
      readonly peer: "clientA" | "clientB"
      readonly hostHash: string
      readonly peerHash: string
    }> = []

    let seq = 0
    for (let tick = 1; tick <= options.totalTicks; tick++) {
      if (options.dropClientBAtTick === tick) {
        hub.dropPeer("clientB")
      }
      if (options.rejoinClientBAtTick === tick) {
        hub.restorePeer("clientB")
        yield* hostNet
          .send({
            channel: "to:clientB",
            seq: ++seq,
            senderId: "host",
            sentAtTick: tick,
            payload: {
              kind: "resync",
              tick: tick - 1,
              snapshot: options.cloneState(hostState)
            } satisfies ResyncBroadcast
          })
          .pipe(Effect.ignore)
      }

      const inputs = options.scriptInputs?.(tick) ?? []
      const commands = options.scriptCommands?.(tick) ?? []

      for (const frame of inputs) {
        const sender = frame.actorId === "clientB" ? clientBNet : clientANet
        yield* sender
          .send({
            channel: "to:host",
            seq: ++seq,
            senderId: sender.peerId,
            sentAtTick: tick,
            payload: { kind: "input", data: frame }
          })
          .pipe(Effect.ignore)
      }
      for (const cmd of commands) {
        yield* clientANet
          .send({
            channel: "to:host",
            seq: ++seq,
            senderId: "clientA",
            sentAtTick: tick,
            payload: { kind: "command", data: cmd }
          })
          .pipe(Effect.ignore)
      }

      const authoritativeInputs = hostInboxInputs.splice(0, hostInboxInputs.length)
      const authoritativeCommands = hostInboxCommands.splice(0, hostInboxCommands.length)
      hostState = options.stepTick(hostState, tick, dt, authoritativeInputs, authoritativeCommands)

      yield* hostNet
        .send({
          channel: "broadcast",
          seq: ++seq,
          senderId: "host",
          sentAtTick: tick,
          payload: {
            kind: "tick",
            tick,
            inputs: authoritativeInputs,
            commands: authoritativeCommands
          } satisfies TickBroadcast
        })
        .pipe(Effect.ignore)

      if (tick % checkpointEvery === 0 || tick === options.totalTicks) {
        const hHash = options.hashState(hostState)
        const aHash = options.hashState(clientAState)
        if (aHash !== hHash) {
          mismatches.push({ tick, peer: "clientA", hostHash: hHash, peerHash: aHash })
        }
        if (clientBNet.getState() === "connected") {
          const bHash = options.hashState(clientBState)
          if (bHash !== hHash) {
            mismatches.push({ tick, peer: "clientB", hostHash: hHash, peerHash: bHash })
          }
        }
      }
    }

    return {
      ok: mismatches.length === 0,
      ticksSimulated: options.totalTicks,
      hostHash: options.hashState(hostState),
      clientAHash: options.hashState(clientAState),
      clientBHash: options.hashState(clientBState),
      mismatches
    }
  })
