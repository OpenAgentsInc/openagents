/**
 * Schema-first Constructed vs. Transient simulation state, typed WorldCommand base,
 * transactional tick rollback, and explicit deferred command boundaries.
 *
 * Pure TypeScript + Effect v4 `Schema` — zero DOM / GPU / Node imports.
 */

import { Effect, Schema } from "effect"
import { fnv1a64Hex } from "./clock.ts"

// ---- Typed Simulation Errors ----

export class SimTickError extends Schema.TaggedError<SimTickError>()(
  "SimTickError",
  {
    system: Schema.String,
    tick: Schema.Number,
    reason: Schema.String
  }
) {}

export class SimAccessViolationError extends Schema.TaggedError<SimAccessViolationError>()(
  "SimAccessViolationError",
  {
    system: Schema.String,
    component: Schema.String,
    operation: Schema.Literals(["read", "write"])
  }
) {}

// ---- Constructed vs. Transient Component Descriptors ----

export type PureSchema<A, I = unknown> = Schema.Codec<A, I, never, never>

export interface ConstructedComponentDescriptor<Name extends string, A, I = unknown> {
  readonly kind: "constructed"
  readonly name: Name
  readonly schema: PureSchema<A, I>
  readonly defaultValue?: (() => A) | undefined
  readonly _encoded?: I | undefined
}

export interface TransientComponentDescriptor<Name extends string, T> {
  readonly kind: "transient"
  readonly name: Name
  readonly _type?: T | undefined
}

export type AnyComponentDescriptor =
  | ConstructedComponentDescriptor<string, any, any>
  | TransientComponentDescriptor<string, any>

/**
 * Declares a durable, Schema-validated simulation component included in world saves,
 * cloud snapshots, state hashes, and deterministic replays.
 */
export const ConstructedComponent = <Name extends string, A, I = unknown>(
  name: Name,
  schema: PureSchema<A, I>,
  defaultValue?: () => A
): ConstructedComponentDescriptor<Name, A, I> => ({
  kind: "constructed",
  name,
  schema,
  defaultValue
})

/**
 * Declares a render/audio/interpolation-only component excluded from saves,
 * snapshots, state hashes, and headless simulations.
 */
export const TransientComponent = <Name extends string, T>(
  name: Name
): TransientComponentDescriptor<Name, T> => ({
  kind: "transient",
  name
})

// ---- Base Command & InputFrame Schemas ----

export const InputFrameSchema = Schema.Struct({
  tick: Schema.Number,
  actorId: Schema.String,
  seq: Schema.Number,
  moveX: Schema.Number,
  moveZ: Schema.Number,
  jump: Schema.Boolean,
  yaw: Schema.Number,
  pitch: Schema.Number,
  action: Schema.optional(Schema.String)
})
export type InputFrame = typeof InputFrameSchema.Type

export const WorldCommandBaseSchema = Schema.Struct({
  commandId: Schema.String,
  tick: Schema.Number,
  actorId: Schema.String,
  actorName: Schema.String,
  wallTimeMs: Schema.Number,
  kind: Schema.String
})
export type WorldCommandBase = typeof WorldCommandBaseSchema.Type

// ---- Canonical JSON & State Digest ----

const canonicalize = (value: unknown): unknown => {
  if (value === null || value === undefined) return value
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return 0
    // Normalize -0 to 0 and quantize sub-1e-6 float noise for cross-engine hash stability
    const v = Object.is(value, -0) ? 0 : value
    return Math.round(v * 1e6) / 1e6
  }
  if (typeof value !== "object") return value
  if (Array.isArray(value)) return value.map(canonicalize)
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  const out: Record<string, unknown> = {}
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!
    const v = record[k]
    if (v !== undefined) {
      out[k] = canonicalize(v)
    }
  }
  return out
}

export const canonicalJson = (value: unknown): string => JSON.stringify(canonicalize(value))

export const computeCanonicalHash = (value: unknown): string => fnv1a64Hex(canonicalJson(value))

// ---- Transactional Schema-Backed Simulation Store ----

export type SimEntityId = string

export interface ConstructedWorldSnapshot {
  readonly version: number
  readonly tick: number
  readonly entities: ReadonlyArray<SimEntityId>
  readonly components: Readonly<Record<string, Readonly<Record<SimEntityId, unknown>>>>
}

export const ConstructedWorldSnapshotSchema = Schema.Struct({
  version: Schema.Number,
  tick: Schema.Number,
  entities: Schema.Array(Schema.String),
  components: Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Unknown))
})

export type DeferredCommand = (store: TransactionalSimStore) => void

export class TransactionalSimStore {
  private readonly constructedDefs = new Map<string, ConstructedComponentDescriptor<string, any, any>>()
  private readonly transientDefs = new Map<string, TransientComponentDescriptor<string, any>>()
  private readonly entities = new Set<SimEntityId>()
  private readonly constructedData = new Map<string, Map<SimEntityId, unknown>>()
  private readonly transientData = new Map<string, Map<SimEntityId, unknown>>()
  private readonly deferredQueue: Array<DeferredCommand> = []
  private _tick = 0

  // Active transaction journal for rollback on system error
  private inTx = false
  private txPrevEntities: Set<SimEntityId> | null = null
  private txPrevConstructed: Map<string, Map<SimEntityId, unknown>> | null = null

  get tick(): number {
    return this._tick
  }

  setTick(tick: number): void {
    this._tick = Math.max(0, Math.floor(tick))
  }

  registerConstructed<Name extends string, A>(
    desc: ConstructedComponentDescriptor<Name, A>
  ): this {
    this.constructedDefs.set(desc.name, desc)
    if (!this.constructedData.has(desc.name)) {
      this.constructedData.set(desc.name, new Map())
    }
    return this
  }

  registerTransient<Name extends string, T>(
    desc: TransientComponentDescriptor<Name, T>
  ): this {
    this.transientDefs.set(desc.name, desc)
    if (!this.transientData.has(desc.name)) {
      this.transientData.set(desc.name, new Map())
    }
    return this
  }

  spawnEntity(id: SimEntityId): SimEntityId {
    this.entities.add(id)
    return id
  }

  despawnEntity(id: SimEntityId): boolean {
    if (!this.entities.delete(id)) return false
    for (const bucket of this.constructedData.values()) {
      bucket.delete(id)
    }
    for (const bucket of this.transientData.values()) {
      bucket.delete(id)
    }
    return true
  }

  hasEntity(id: SimEntityId): boolean {
    return this.entities.has(id)
  }

  listEntities(): ReadonlyArray<SimEntityId> {
    return Array.from(this.entities).sort()
  }

  setConstructed<Name extends string, A>(
    desc: ConstructedComponentDescriptor<Name, A>,
    entityId: SimEntityId,
    value: A
  ): void {
    if (!this.constructedDefs.has(desc.name)) {
      this.registerConstructed(desc)
    }
    this.entities.add(entityId)
    const validated = Schema.decodeUnknownSync(desc.schema)(value)
    this.constructedData.get(desc.name)!.set(entityId, validated)
  }

  getConstructed<Name extends string, A>(
    desc: ConstructedComponentDescriptor<Name, A>,
    entityId: SimEntityId
  ): A | undefined {
    return this.constructedData.get(desc.name)?.get(entityId) as A | undefined
  }

  deleteConstructed<Name extends string, A>(
    desc: ConstructedComponentDescriptor<Name, A>,
    entityId: SimEntityId
  ): boolean {
    return this.constructedData.get(desc.name)?.delete(entityId) ?? false
  }

  entriesConstructed<Name extends string, A>(
    desc: ConstructedComponentDescriptor<Name, A>
  ): ReadonlyArray<readonly [SimEntityId, A]> {
    const map = this.constructedData.get(desc.name)
    if (!map) return []
    return Array.from(map.entries())
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) as ReadonlyArray<readonly [SimEntityId, A]>
  }

  setTransient<Name extends string, T>(
    desc: TransientComponentDescriptor<Name, T>,
    entityId: SimEntityId,
    value: T
  ): void {
    if (!this.transientDefs.has(desc.name)) {
      this.registerTransient(desc)
    }
    this.entities.add(entityId)
    this.transientData.get(desc.name)!.set(entityId, value)
  }

  getTransient<Name extends string, T>(
    desc: TransientComponentDescriptor<Name, T>,
    entityId: SimEntityId
  ): T | undefined {
    return this.transientData.get(desc.name)?.get(entityId) as T | undefined
  }

  /** Queues a structural mutation to run at the explicit `applyDeferred()` boundary. */
  defer(cmd: DeferredCommand): void {
    this.deferredQueue.push(cmd)
  }

  /** Applies all queued deferred structural mutations in FIFO order. */
  applyDeferred(): number {
    const count = this.deferredQueue.length
    while (this.deferredQueue.length > 0) {
      const fn = this.deferredQueue.shift()!
      fn(this)
    }
    return count
  }

  beginTransaction(): void {
    if (this.inTx) return
    this.inTx = true
    this.txPrevEntities = new Set(this.entities)
    this.txPrevConstructed = new Map()
    for (const [compName, bucket] of this.constructedData.entries()) {
      const cloned = new Map<SimEntityId, unknown>()
      for (const [eid, val] of bucket.entries()) {
        cloned.set(eid, structuredClone(val))
      }
      this.txPrevConstructed.set(compName, cloned)
    }
  }

  commitTransaction(): void {
    this.inTx = false
    this.txPrevEntities = null
    this.txPrevConstructed = null
  }

  rollbackTransaction(): void {
    if (!this.inTx || !this.txPrevEntities || !this.txPrevConstructed) return
    this.entities.clear()
    for (const id of this.txPrevEntities) {
      this.entities.add(id)
    }
    this.constructedData.clear()
    for (const [compName, bucket] of this.txPrevConstructed.entries()) {
      this.constructedData.set(compName, bucket)
    }
    this.deferredQueue.length = 0
    this.inTx = false
    this.txPrevEntities = null
    this.txPrevConstructed = null
  }

  /** Serializes ONLY Constructed components (Transient render/audio state is excluded). */
  snapshotConstructed(): ConstructedWorldSnapshot {
    const components: Record<string, Record<SimEntityId, unknown>> = {}
    const names = Array.from(this.constructedDefs.keys()).sort()
    for (const name of names) {
      const def = this.constructedDefs.get(name)!
      const bucket = this.constructedData.get(name)
      const encodedBucket: Record<SimEntityId, unknown> = {}
      if (bucket) {
        const ids = Array.from(bucket.keys()).sort()
        for (const id of ids) {
          encodedBucket[id] = Schema.encodeSync(def.schema)(bucket.get(id))
        }
      }
      components[name] = encodedBucket
    }
    return {
      version: 1,
      tick: this._tick,
      entities: this.listEntities(),
      components
    }
  }

  /** Restores all Constructed components from a validated snapshot. Transient state is cleared. */
  restoreConstructed(rawSnapshot: unknown): void {
    const snap = Schema.decodeUnknownSync(ConstructedWorldSnapshotSchema)(rawSnapshot)
    this._tick = snap.tick
    this.entities.clear()
    for (const id of snap.entities) {
      this.entities.add(id)
    }
    for (const bucket of this.constructedData.values()) {
      bucket.clear()
    }
    for (const bucket of this.transientData.values()) {
      bucket.clear()
    }
    for (const [name, rawBucket] of Object.entries(snap.components)) {
      const def = this.constructedDefs.get(name)
      if (!def) continue
      const target = this.constructedData.get(name)!
      for (const [id, rawVal] of Object.entries(rawBucket)) {
        target.set(id, Schema.decodeUnknownSync(def.schema)(rawVal))
      }
    }
  }

  /** Deterministic 64-bit hex digest of all Constructed state (Transient components ignored). */
  computeStateHash(): string {
    return computeCanonicalHash(this.snapshotConstructed())
  }
}

// ---- Access-Controlled System Schedule with Transactional Rollback ----

export interface SystemContext {
  readonly tick: number
  readonly dt: number
  readonly read: <Name extends string, A>(
    desc: ConstructedComponentDescriptor<Name, A>,
    entityId: SimEntityId
  ) => Effect.Effect<A | undefined, SimAccessViolationError>
  readonly entries: <Name extends string, A>(
    desc: ConstructedComponentDescriptor<Name, A>
  ) => Effect.Effect<ReadonlyArray<readonly [SimEntityId, A]>, SimAccessViolationError>
  readonly write: <Name extends string, A>(
    desc: ConstructedComponentDescriptor<Name, A>,
    entityId: SimEntityId,
    value: A
  ) => Effect.Effect<void, SimAccessViolationError>
  readonly defer: (cmd: DeferredCommand) => void
}

export interface SimSystem {
  readonly name: string
  readonly reads: ReadonlyArray<string>
  readonly writes: ReadonlyArray<string>
  readonly run: (ctx: SystemContext) => Effect.Effect<void, SimTickError | SimAccessViolationError>
}

/**
 * Executes an ordered list of simulation systems against `store`.
 * Each system runs inside a transaction: if a system fails or violates declared read/write
 * permissions, its partial writes are rolled back cleanly before returning the typed error.
 * Deferred commands execute at the explicit schedule boundary after each system commits.
 */
export const runSimSchedule = (
  store: TransactionalSimStore,
  systems: ReadonlyArray<SimSystem>,
  tick: number,
  dt: number
): Effect.Effect<void, SimTickError | SimAccessViolationError> =>
  Effect.gen(function* () {
    store.setTick(tick)
    for (const sys of systems) {
      const readSet = new Set([...sys.reads, ...sys.writes])
      const writeSet = new Set(sys.writes)

      const ctx: SystemContext = {
        tick,
        dt,
        read: (desc, entityId) =>
          readSet.has(desc.name)
            ? Effect.succeed(store.getConstructed(desc, entityId))
            : Effect.fail(
                new SimAccessViolationError({
                  system: sys.name,
                  component: desc.name,
                  operation: "read"
                })
              ),
        entries: (desc) =>
          readSet.has(desc.name)
            ? Effect.succeed(store.entriesConstructed(desc))
            : Effect.fail(
                new SimAccessViolationError({
                  system: sys.name,
                  component: desc.name,
                  operation: "read"
                })
              ),
        write: (desc, entityId, value) =>
          writeSet.has(desc.name)
            ? Effect.sync(() => {
                store.setConstructed(desc, entityId, value)
              })
            : Effect.fail(
                new SimAccessViolationError({
                  system: sys.name,
                  component: desc.name,
                  operation: "write"
                })
              ),
        defer: (cmd) => {
          store.defer(cmd)
        }
      }

      store.beginTransaction()
      const exit = yield* Effect.exit(sys.run(ctx))
      if (exit._tag === "Failure") {
        store.rollbackTransaction()
        return yield* Effect.failCause(exit.cause)
      }
      store.applyDeferred()
      store.commitTransaction()
    }
  })
