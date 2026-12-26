/**
 * Schema-Checked `Factory.define`, 100% Deterministic Seeded `Faker` PRNG,
 * and `RefreshDatabase` Savepoint Rollback Isolation (`@openagentsinc/effuse/server/factory`).
 */
import { Clock, Context, Effect, Option } from "effect"
import { Db, type DbError } from "./db.js"
import { camelCase, foreignKeyName } from "./inflector.js"
import type { AnyRow, DefinedModel, ModelError } from "./model.js"

const CROCKFORD_B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
const ALPHANUM = "abcdefghijklmnopqrstuvwxyz0123456789"
const HEX_CHARS = "0123456789abcdef"

const FIRST_NAMES = [
  "Ada",
  "Grace",
  "Linus",
  "Margaret",
  "Ken",
  "Barbara",
  "Donald",
  "Leslie",
  "Radia",
  "Edsger"
] as const

const LAST_NAMES = [
  "Lovelace",
  "Hopper",
  "Torvalds",
  "Hamilton",
  "Thompson",
  "Liskov",
  "Knuth",
  "Lamport",
  "Perlman",
  "Dijkstra"
] as const

const WORDS = [
  "effuse",
  "durable",
  "workflow",
  "kernel",
  "vector",
  "stream",
  "replica",
  "atomic",
  "surface",
  "router",
  "telemetry",
  "horizon",
  "snapshot",
  "quorum",
  "pipeline",
  "merkle"
] as const

export interface DeterministicFaker {
  readonly nextUint32: () => number
  readonly nextFloat: () => number
  readonly intBetween: (min: number, max: number) => number
  readonly floatBetween: (min: number, max: number) => number
  readonly bool: (probabilityTrue?: number | undefined) => boolean
  readonly pick: <T>(items: ReadonlyArray<T>) => T
  readonly alphaNumeric: (length: number) => string
  readonly hex: (length: number) => string
  readonly ulid: (timestampMs?: number | undefined) => string
  readonly uuid: () => string
  readonly handle: () => string
  readonly name: () => string
  readonly email: (domain?: string | undefined) => string
  readonly sentence: (wordCount?: number | undefined) => string
  readonly paragraph: (sentenceCount?: number | undefined) => string
  readonly usdCents: (minCents?: number | undefined, maxCents?: number | undefined) => number
  readonly vector: (dimensions: number) => ReadonlyArray<number>
}

export function createDeterministicFaker(seed = 0x5eed_c10a): DeterministicFaker {
  let state = (seed >>> 0) || 0x9e3779b9

  const nextUint32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return (t ^ (t >>> 14)) >>> 0
  }

  const nextFloat = (): number => nextUint32() / 4_294_967_296

  const intBetween = (min: number, max: number): number => {
    const lo = Math.ceil(Math.min(min, max))
    const hi = Math.floor(Math.max(min, max))
    if (hi <= lo) return lo
    return lo + (nextUint32() % (hi - lo + 1))
  }

  const floatBetween = (min: number, max: number): number => min + nextFloat() * (max - min)

  const bool = (probabilityTrue = 0.5): boolean => nextFloat() < probabilityTrue

  const pick = <T>(items: ReadonlyArray<T>): T => {
    if (items.length === 0) {
      throw new RangeError("Faker.pick requires a non-empty array.")
    }
    return items[nextUint32() % items.length]!
  }

  const alphaNumeric = (length: number): string => {
    let out = ""
    for (let i = 0; i < length; i++) {
      out += ALPHANUM[nextUint32() % ALPHANUM.length]
    }
    return out
  }

  const hex = (length: number): string => {
    let out = ""
    for (let i = 0; i < length; i++) {
      out += HEX_CHARS[nextUint32() % 16]
    }
    return out
  }

  const ulid = (timestampMs = 1_766_700_000_000): string => {
    let t = Math.max(0, Math.trunc(timestampMs))
    const timeChars = new Array<string>(10)
    for (let i = 9; i >= 0; i--) {
      timeChars[i] = CROCKFORD_B32[t % 32]!
      t = Math.floor(t / 32)
    }
    let randPart = ""
    for (let i = 0; i < 16; i++) {
      randPart += CROCKFORD_B32[nextUint32() % 32]
    }
    return `${timeChars.join("")}${randPart}`
  }

  const uuid = (): string =>
    `${hex(8)}-${hex(4)}-4${hex(3)}-${["8", "9", "a", "b"][nextUint32() % 4]}${hex(3)}-${hex(12)}`

  const handle = (): string =>
    `${pick(FIRST_NAMES).toLowerCase()}_${alphaNumeric(5)}`

  const name = (): string => `${pick(FIRST_NAMES)} ${pick(LAST_NAMES)}`

  const email = (domain = "example.com"): string => `${handle()}@${domain}`

  const sentence = (wordCount = 7): string => {
    const count = Math.max(2, wordCount)
    const chosen: Array<string> = []
    for (let i = 0; i < count; i++) {
      chosen.push(pick(WORDS))
    }
    const first = chosen[0]!
    chosen[0] = first[0]!.toUpperCase() + first.slice(1)
    return `${chosen.join(" ")}.`
  }

  const paragraph = (sentenceCount = 3): string => {
    const out: Array<string> = []
    for (let i = 0; i < Math.max(1, sentenceCount); i++) {
      out.push(sentence(intBetween(5, 9)))
    }
    return out.join(" ")
  }

  const usdCents = (minCents = 100, maxCents = 10_000): number =>
    intBetween(minCents, maxCents)

  const vector = (dimensions: number): ReadonlyArray<number> => {
    const raw: Array<number> = []
    let normSq = 0
    for (let i = 0; i < dimensions; i++) {
      const v = floatBetween(-1, 1)
      raw.push(v)
      normSq += v * v
    }
    const norm = normSq > 0 ? Math.sqrt(normSq) : 1
    return raw.map((v) => Number((v / norm).toFixed(6)))
  }

  return {
    nextUint32,
    nextFloat,
    intBetween,
    floatBetween,
    bool,
    pick,
    alphaNumeric,
    hex,
    ulid,
    uuid,
    handle,
    name,
    email,
    sentence,
    paragraph,
    usdCents,
    vector
  }
}

export const FakerSeedRef = Context.Reference<number>(
  "@openagentsinc/effuse/server/FakerSeed",
  { defaultValue: () => 0x5eed_c10a }
)

export interface FactoryContext {
  readonly faker: DeterministicFaker
  readonly seq: number
}

export type FactoryStateTransform<Row extends AnyRow> = (
  ctx: FactoryContext,
  current: Partial<Row> & Record<string, unknown>
) => Partial<Row> & Record<string, unknown>

interface ParentLink {
  readonly relationName: string
  readonly parentOrFactory: ModelFactory<any, any> | AnyRow
}

interface ChildLink {
  readonly relationName: string
  readonly childFactory: ModelFactory<any, any>
  readonly count: number
}

export class ModelFactory<
  Row extends AnyRow,
  States extends Readonly<Record<string, FactoryStateTransform<Row>>> = Record<never, never>
> {
  private readonly model: DefinedModel<Row>
  private readonly baseBuilder: (ctx: FactoryContext) => Partial<Row> & Record<string, unknown>
  private readonly stateRegistry: States
  private readonly activeStates: ReadonlyArray<string>
  private readonly parentLinks: ReadonlyArray<ParentLink>
  private readonly childLinks: ReadonlyArray<ChildLink>
  private readonly counterRef: { seq: number }

  constructor(params: {
    readonly model: DefinedModel<Row>
    readonly baseBuilder: (ctx: FactoryContext) => Partial<Row> & Record<string, unknown>
    readonly stateRegistry: States
    readonly activeStates?: ReadonlyArray<string> | undefined
    readonly parentLinks?: ReadonlyArray<ParentLink> | undefined
    readonly childLinks?: ReadonlyArray<ChildLink> | undefined
    readonly counterRef?: { seq: number } | undefined
  }) {
    this.model = params.model
    this.baseBuilder = params.baseBuilder
    this.stateRegistry = params.stateRegistry
    this.activeStates = params.activeStates ?? []
    this.parentLinks = params.parentLinks ?? []
    this.childLinks = params.childLinks ?? []
    this.counterRef = params.counterRef ?? { seq: 0 }
  }

  states<NextStates extends Readonly<Record<string, FactoryStateTransform<Row>>>>(
    definitions: NextStates
  ): ModelFactory<Row, States & NextStates> {
    return new ModelFactory({
      model: this.model,
      baseBuilder: this.baseBuilder,
      stateRegistry: { ...this.stateRegistry, ...definitions },
      activeStates: this.activeStates,
      parentLinks: this.parentLinks,
      childLinks: this.childLinks,
      counterRef: this.counterRef
    })
  }

  state(name: keyof States & string): ModelFactory<Row, States> {
    return new ModelFactory({
      model: this.model,
      baseBuilder: this.baseBuilder,
      stateRegistry: this.stateRegistry,
      activeStates: [...this.activeStates, name],
      parentLinks: this.parentLinks,
      childLinks: this.childLinks,
      counterRef: this.counterRef
    })
  }

  for(
    relationName: string,
    parentOrFactory: ModelFactory<any, any> | AnyRow
  ): ModelFactory<Row, States> {
    return new ModelFactory({
      model: this.model,
      baseBuilder: this.baseBuilder,
      stateRegistry: this.stateRegistry,
      activeStates: this.activeStates,
      parentLinks: [...this.parentLinks, { relationName, parentOrFactory }],
      childLinks: this.childLinks,
      counterRef: this.counterRef
    })
  }

  has(
    relationName: string,
    childFactory: ModelFactory<any, any>,
    count = 1
  ): ModelFactory<Row, States> {
    return new ModelFactory({
      model: this.model,
      baseBuilder: this.baseBuilder,
      stateRegistry: this.stateRegistry,
      activeStates: this.activeStates,
      parentLinks: this.parentLinks,
      childLinks: [...this.childLinks, { relationName, childFactory, count }]
    })
  }

  resetSequence(): void {
    this.counterRef.seq = 0
  }

  private buildAttributes(
    seed: number,
    nowIso: string,
    overrides?: (Partial<Row> & Record<string, unknown>) | undefined
  ): Partial<Row> & Record<string, unknown> {
    this.counterRef.seq += 1
    const seq = this.counterRef.seq
    const faker = createDeterministicFaker((seed ^ Math.imul(seq, 0x9e3779b9)) >>> 0)
    const ctx: FactoryContext = { faker, seq }

    let attrs = { ...this.baseBuilder(ctx) }
    for (const stateName of this.activeStates) {
      const fn = this.stateRegistry[stateName]
      if (fn) {
        attrs = { ...attrs, ...fn(ctx, attrs) }
      }
    }
    if (this.model.timestamps) {
      if (attrs.createdAt === undefined) (attrs as Record<string, unknown>).createdAt = nowIso
      if (attrs.updatedAt === undefined) (attrs as Record<string, unknown>).updatedAt = nowIso
    }
    if (this.model.softDeletes && attrs.deletedAt === undefined) {
      ;(attrs as Record<string, unknown>).deletedAt = null
    }
    if (overrides) {
      attrs = { ...attrs, ...overrides }
    }
    return attrs
  }

  make(
    overrides?: (Partial<Row> & Record<string, unknown>) | undefined
  ): Effect.Effect<Row, ModelError> {
    const self = this
    return Effect.gen(function* () {
      const seed = yield* FakerSeedRef
      const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
      const attrs = self.buildAttributes(seed, nowIso, overrides)
      return (yield* self.model.hydrateRow(attrs)) as Row
    })
  }

  makeMany(
    count: number,
    overrides?: (Partial<Row> & Record<string, unknown>) | undefined
  ): Effect.Effect<ReadonlyArray<Row>, ModelError> {
    const self = this
    return Effect.gen(function* () {
      const out: Array<Row> = []
      for (let i = 0; i < count; i++) {
        out.push(yield* self.make(overrides))
      }
      return out
    })
  }

  create(
    overrides?: (Partial<Row> & Record<string, unknown>) | undefined
  ): Effect.Effect<Row, DbError | ModelError, Db> {
    const self = this
    return Effect.gen(function* () {
      const seed = yield* FakerSeedRef
      const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
      const parentFkOverrides: Record<string, unknown> = {}

      for (const link of self.parentLinks) {
        const rel = self.model.getRelations()[link.relationName]
        const parentRow: AnyRow =
          link.parentOrFactory instanceof ModelFactory
            ? yield* link.parentOrFactory.create()
            : link.parentOrFactory
        if (rel && rel._tag === "BelongsTo") {
          const target = rel.target()
          const fkProp = rel.foreignKey ?? camelCase(foreignKeyName(target.name))
          const ownerProp = rel.ownerKey ?? target.primaryKey
          parentFkOverrides[fkProp] = parentRow[ownerProp]
        }
      }

      const attrs = self.buildAttributes(seed, nowIso, {
        ...parentFkOverrides,
        ...(overrides ?? {})
      } as Partial<Row> & Record<string, unknown>)

      const created = yield* self.model.create(attrs)

      for (const child of self.childLinks) {
        const rel = self.model.getRelations()[child.relationName]
        if (rel && (rel._tag === "HasMany" || rel._tag === "HasOne")) {
          const fkProp = rel.foreignKey ?? camelCase(foreignKeyName(self.model.name))
          const localProp = rel.localKey ?? self.model.primaryKey
          yield* child.childFactory.createMany(child.count, {
            [fkProp]: created[localProp]
          })
        }
      }

      return created
    })
  }

  createMany(
    count: number,
    overrides?: (Partial<Row> & Record<string, unknown>) | undefined
  ): Effect.Effect<ReadonlyArray<Row>, DbError | ModelError, Db> {
    const self = this
    return Effect.gen(function* () {
      const out: Array<Row> = []
      for (let i = 0; i < count; i++) {
        out.push(yield* self.create(overrides))
      }
      return out
    })
  }
}

/**
 * Wraps an Effect in a database transaction/savepoint that unconditionally rolls back on exit,
 * providing zero-leak per-test database isolation across SQLite, PostgreSQL, and MySQL.
 */
export function RefreshDatabase<A, E, R>(
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E | DbError, R | Db> {
  return Effect.gen(function* () {
    const db = yield* Db
    let result!: A
    const sentinelRollback = { _tag: "__RefreshDatabaseRollback__" } as const
    const txExit = yield* Effect.exit(
      db.transaction(
        Effect.gen(function* () {
          result = yield* effect
          return yield* Effect.fail(sentinelRollback)
        })
      )
    )
    if (txExit._tag === "Failure") {
      const errOpt = Option.fromNullishOr(
        txExit.cause.reasons.find((r) => r._tag === "Fail") as
          | { readonly error: unknown }
          | undefined
      )
      if (
        Option.isSome(errOpt) &&
        typeof errOpt.value.error === "object" &&
        errOpt.value.error !== null &&
        (errOpt.value.error as { readonly _tag?: unknown })._tag ===
          "__RefreshDatabaseRollback__"
      ) {
        return result
      }
      return yield* txExit as unknown as Effect.Effect<A, E | DbError, R>
    }
    return result
  })
}

export const Factory = {
  define<Row extends AnyRow>(
    model: DefinedModel<Row>,
    builder: (ctx: FactoryContext) => Partial<Row> & Record<string, unknown>
  ): ModelFactory<Row> {
    return new ModelFactory({
      model,
      baseBuilder: builder,
      stateRegistry: {}
    })
  },
  faker: createDeterministicFaker
} as const
