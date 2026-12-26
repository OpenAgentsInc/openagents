/**
 * Typed `Model.define`, Immutable Query Builder, Relationships, Filtered Eager Loading,
 * `pgvector` `<=>` Cosine Search, JSON Path Updates & Writer-Pinned Mutations (`#15086`).
 */
import { createHash } from "node:crypto"
import { Clock, Effect, Option, Schema } from "effect"
import { Db, type DbError, quoteIdentifierForDialect, type SqlDialect } from "./db.js"
import { camelCase, foreignKeyName, snakeCase, tableName } from "./inflector.js"
import {
  compileCompositeCursorPredicate,
  type CursorPage,
  type CursorPaginateOptions,
  type CursorPaginationError,
  decodeCursorToken,
  encodeCursorToken,
  type OffsetPage,
  type OffsetPaginateOptions,
  type SimplePage,
  type SortColumnSpec
} from "./pagination.js"

export class ModelError extends Schema.TaggedError<ModelError>()(
  "ModelError",
  {
    code: Schema.Literals([
      "not_found",
      "decode_failed",
      "encode_failed",
      "unknown_relation",
      "invalid_relation_op",
      "vector_error"
    ]),
    model: Schema.String,
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export type AnyRow = Record<string, unknown>

export type RelationDescriptor =
  | BelongsToDescriptor
  | HasOneDescriptor
  | HasManyDescriptor
  | BelongsToManyDescriptor
  | HasManyThroughDescriptor
  | MorphManyDescriptor
  | MorphToDescriptor

export interface BelongsToDescriptor {
  readonly _tag: "BelongsTo"
  readonly target: () => AnyModelDefinition
  readonly foreignKey?: string | undefined
  readonly ownerKey?: string | undefined
}

export interface HasOneDescriptor {
  readonly _tag: "HasOne"
  readonly target: () => AnyModelDefinition
  readonly foreignKey?: string | undefined
  readonly localKey?: string | undefined
}

export interface HasManyDescriptor {
  readonly _tag: "HasMany"
  readonly target: () => AnyModelDefinition
  readonly foreignKey?: string | undefined
  readonly localKey?: string | undefined
}

export interface BelongsToManyDescriptor {
  readonly _tag: "BelongsToMany"
  readonly target: () => AnyModelDefinition
  readonly pivotTable?: string | undefined
  readonly foreignPivotKey?: string | undefined
  readonly relatedPivotKey?: string | undefined
  readonly parentKey?: string | undefined
  readonly relatedKey?: string | undefined
  readonly pivotColumns?: ReadonlyArray<string> | undefined
}

export interface HasManyThroughDescriptor {
  readonly _tag: "HasManyThrough"
  readonly target: () => AnyModelDefinition
  readonly through: () => AnyModelDefinition
  readonly firstKey?: string | undefined
  readonly secondKey?: string | undefined
  readonly localKey?: string | undefined
  readonly secondLocalKey?: string | undefined
}

export interface MorphManyDescriptor {
  readonly _tag: "MorphMany"
  readonly target: () => AnyModelDefinition
  readonly morphName: string
  readonly typeValue?: string | undefined
  readonly typeColumn?: string | undefined
  readonly idColumn?: string | undefined
  readonly localKey?: string | undefined
}

export interface MorphToDescriptor {
  readonly _tag: "MorphTo"
  readonly typeColumn: string
  readonly idColumn: string
  readonly targets: Readonly<Record<string, () => AnyModelDefinition>>
}

export interface RelationDSL {
  belongsTo(
    target: () => AnyModelDefinition,
    options?: { readonly foreignKey?: string | undefined; readonly ownerKey?: string | undefined }
  ): BelongsToDescriptor
  hasOne(
    target: () => AnyModelDefinition,
    options?: { readonly foreignKey?: string | undefined; readonly localKey?: string | undefined }
  ): HasOneDescriptor
  hasMany(
    target: () => AnyModelDefinition,
    options?: { readonly foreignKey?: string | undefined; readonly localKey?: string | undefined }
  ): HasManyDescriptor
  belongsToMany(
    target: () => AnyModelDefinition,
    options?: {
      readonly pivotTable?: string | undefined
      readonly foreignPivotKey?: string | undefined
      readonly relatedPivotKey?: string | undefined
      readonly parentKey?: string | undefined
      readonly relatedKey?: string | undefined
      readonly pivotColumns?: ReadonlyArray<string> | undefined
    }
  ): BelongsToManyDescriptor
  hasManyThrough(
    target: () => AnyModelDefinition,
    through: () => AnyModelDefinition,
    options?: {
      readonly firstKey?: string | undefined
      readonly secondKey?: string | undefined
      readonly localKey?: string | undefined
      readonly secondLocalKey?: string | undefined
    }
  ): HasManyThroughDescriptor
  morphMany(
    target: () => AnyModelDefinition,
    options: {
      readonly morphName: string
      readonly typeValue?: string | undefined
      readonly typeColumn?: string | undefined
      readonly idColumn?: string | undefined
      readonly localKey?: string | undefined
    }
  ): MorphManyDescriptor
  morphTo(options: {
    readonly typeColumn: string
    readonly idColumn: string
    readonly targets: Readonly<Record<string, () => AnyModelDefinition>>
  }): MorphToDescriptor
}

const relationDsl: RelationDSL = {
  belongsTo: (target, options) => ({
    _tag: "BelongsTo",
    target,
    ...(options?.foreignKey !== undefined ? { foreignKey: options.foreignKey } : {}),
    ...(options?.ownerKey !== undefined ? { ownerKey: options.ownerKey } : {})
  }),
  hasOne: (target, options) => ({
    _tag: "HasOne",
    target,
    ...(options?.foreignKey !== undefined ? { foreignKey: options.foreignKey } : {}),
    ...(options?.localKey !== undefined ? { localKey: options.localKey } : {})
  }),
  hasMany: (target, options) => ({
    _tag: "HasMany",
    target,
    ...(options?.foreignKey !== undefined ? { foreignKey: options.foreignKey } : {}),
    ...(options?.localKey !== undefined ? { localKey: options.localKey } : {})
  }),
  belongsToMany: (target, options) => ({
    _tag: "BelongsToMany",
    target,
    ...(options?.pivotTable !== undefined ? { pivotTable: options.pivotTable } : {}),
    ...(options?.foreignPivotKey !== undefined ? { foreignPivotKey: options.foreignPivotKey } : {}),
    ...(options?.relatedPivotKey !== undefined ? { relatedPivotKey: options.relatedPivotKey } : {}),
    ...(options?.parentKey !== undefined ? { parentKey: options.parentKey } : {}),
    ...(options?.relatedKey !== undefined ? { relatedKey: options.relatedKey } : {}),
    ...(options?.pivotColumns !== undefined ? { pivotColumns: options.pivotColumns } : {})
  }),
  hasManyThrough: (target, through, options) => ({
    _tag: "HasManyThrough",
    target,
    through,
    ...(options?.firstKey !== undefined ? { firstKey: options.firstKey } : {}),
    ...(options?.secondKey !== undefined ? { secondKey: options.secondKey } : {}),
    ...(options?.localKey !== undefined ? { localKey: options.localKey } : {}),
    ...(options?.secondLocalKey !== undefined ? { secondLocalKey: options.secondLocalKey } : {})
  }),
  morphMany: (target, options) => ({
    _tag: "MorphMany",
    target,
    morphName: options.morphName,
    ...(options.typeValue !== undefined ? { typeValue: options.typeValue } : {}),
    ...(options.typeColumn !== undefined ? { typeColumn: options.typeColumn } : {}),
    ...(options.idColumn !== undefined ? { idColumn: options.idColumn } : {}),
    ...(options.localKey !== undefined ? { localKey: options.localKey } : {})
  }),
  morphTo: (options) => ({
    _tag: "MorphTo",
    typeColumn: options.typeColumn,
    idColumn: options.idColumn,
    targets: options.targets
  })
}

export type ComparisonOp = "=" | "!=" | "<>" | "<" | "<=" | ">" | ">=" | "LIKE" | "ILIKE"

type WhereClause =
  | { readonly tag: "cmp"; readonly column: string; readonly op: ComparisonOp; readonly value: unknown }
  | { readonly tag: "likeEscaped"; readonly column: string; readonly pattern: string }
  | { readonly tag: "in"; readonly column: string; readonly values: ReadonlyArray<unknown> }
  | { readonly tag: "null"; readonly column: string; readonly negated: boolean }
  | {
      readonly tag: "existsRelation"
      readonly relationName: string
      readonly filter: ((q: ModelQueryBuilder<AnyRow>) => ModelQueryBuilder<AnyRow>) | null
    }

interface EagerLoadSpec {
  readonly relationName: string
  readonly filter: ((q: ModelQueryBuilder<AnyRow>) => ModelQueryBuilder<AnyRow>) | null
}

interface CountSubquerySpec {
  readonly relationName: string
  readonly alias: string
  readonly filter: ((q: ModelQueryBuilder<AnyRow>) => ModelQueryBuilder<AnyRow>) | null
}

export interface VectorSimilarityOptions {
  readonly vector?: ReadonlyArray<number> | Float32Array | undefined
  readonly text?: string | undefined
  readonly dimensions?: number | undefined
  readonly maxDistance?: number | undefined
  readonly embed?:
    | ((text: string) => Effect.Effect<ReadonlyArray<number> | Float32Array, ModelError>)
    | undefined
}

interface QueryState {
  readonly wheres: ReadonlyArray<WhereClause>
  readonly orders: ReadonlyArray<SortColumnSpec>
  readonly limitVal: number | null
  readonly offsetVal: number | null
  readonly lockMode: "none" | "update" | "update_skip_locked" | "share"
  readonly includeTrashed: boolean
  readonly eagerLoads: ReadonlyArray<EagerLoadSpec>
  readonly countSubqueries: ReadonlyArray<CountSubquerySpec>
  readonly vectorSearch:
    | {
        readonly column: string
        readonly options: VectorSimilarityOptions
      }
    | null
}

const INITIAL_QUERY_STATE: QueryState = {
  wheres: [],
  orders: [],
  limitVal: null,
  offsetVal: null,
  lockMode: "none",
  includeTrashed: false,
  eagerLoads: [],
  countSubqueries: [],
  vectorSearch: null
}

export function deterministicTextEmbedding(text: string, dimensions = 8): Array<number> {
  const dims = Math.max(2, Math.trunc(dimensions))
  const raw = new Float64Array(dims)
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 0)
  const items = tokens.length > 0 ? tokens : [text.toLowerCase()]
  for (const tok of items) {
    const digest = createHash("sha256").update(tok, "utf8").digest()
    for (let i = 0; i < dims; i++) {
      const b = digest[i % digest.length] ?? 0
      raw[i]! += (b / 127.5) - 1.0
    }
  }
  let normSq = 0
  for (let i = 0; i < dims; i++) {
    normSq += raw[i]! * raw[i]!
  }
  const norm = normSq > 0 ? Math.sqrt(normSq) : 1
  const out: Array<number> = []
  for (let i = 0; i < dims; i++) {
    out.push(Number((raw[i]! / norm).toFixed(6)))
  }
  return out
}

export function cosineDistance(
  a: ReadonlyArray<number> | Float32Array,
  b: ReadonlyArray<number> | Float32Array
): number {
  const len = Math.min(a.length, b.length)
  if (len === 0) return 1
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < len; i++) {
    const va = a[i] ?? 0
    const vb = b[i] ?? 0
    dot += va * vb
    normA += va * va
    normB += vb * vb
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  if (denom === 0) return 1
  return Math.max(0, 1 - dot / denom)
}

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, "\\$&")
}

function unwrapOptionalInput<V>(input: Option.Option<V> | V | null | undefined): V | undefined {
  if (Option.isOption(input)) {
    return Option.isSome(input) ? input.value : undefined
  }
  if (input === null || input === undefined) {
    return undefined
  }
  return input
}

export function normalizeCanonicalIsoUtc(value: unknown): unknown {
  if (value instanceof Date) {
    return value.toISOString()
  }
  if (typeof value !== "string") {
    return value
  }
  const trimmed = value.trim()
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(trimmed)) {
    return trimmed
  }
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(trimmed)) {
    const isoCandidate = /[Z+-]\d*$/.test(trimmed)
      ? trimmed.replace(" ", "T")
      : `${trimmed.replace(" ", "T")}Z`
    const parsed = new Date(isoCandidate)
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString()
    }
  }
  return value
}

interface FieldCodecMeta {
  readonly propName: string
  readonly sqlColumn: string
  readonly astTag: string
  readonly hasEncoding: boolean
  readonly isTimestampLike: boolean
  readonly isVectorArray: boolean
}

function astContainsTag(ast: unknown, targetTag: string): boolean {
  if (!ast || typeof ast !== "object") return false
  const tagged = ast as { readonly _tag?: string; readonly types?: ReadonlyArray<unknown> }
  if (tagged._tag === targetTag) return true
  if (tagged._tag === "Union" && Array.isArray(tagged.types)) {
    return tagged.types.some((t) => astContainsTag(t, targetTag))
  }
  return false
}

function introspectStructFields(
  schema: Schema.Codec<any, any, never, never>,
  columnMap?: Readonly<Record<string, string>> | undefined
): ReadonlyArray<FieldCodecMeta> {
  const fieldsObj = (schema as unknown as { readonly fields?: Record<string, { readonly ast?: unknown }> }).fields
  if (!fieldsObj || typeof fieldsObj !== "object") {
    return []
  }
  const out: Array<FieldCodecMeta> = []
  for (const [propName, fieldSchema] of Object.entries(fieldsObj)) {
    const ast = fieldSchema?.ast as
      | {
          readonly _tag?: string
          readonly encoding?: ReadonlyArray<unknown> | undefined
        }
      | undefined
    const astTag = ast?._tag ?? "Unknown"
    const hasEncoding = Array.isArray(ast?.encoding) && ast.encoding.length > 0
    const sqlColumn = columnMap?.[propName] ?? snakeCase(propName)
    const isTimestampLike =
      propName === "createdAt" ||
      propName === "updatedAt" ||
      propName === "deletedAt" ||
      propName.endsWith("At") ||
      sqlColumn.endsWith("_at")
    const isVectorArray = !hasEncoding && astContainsTag(ast, "Arrays")
    out.push({
      propName,
      sqlColumn,
      astTag,
      hasEncoding,
      isTimestampLike,
      isVectorArray
    })
  }
  return out
}

function toPostgresJsonPathArrayLiteral(dotOrDollarPath: string): string {
  const cleaned = dotOrDollarPath.trim().replace(/^\$\.?/, "")
  const segments = cleaned
    .split(".")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  return `{${segments.map((s) => `"${s.replace(/"/g, '\\"')}"`).join(",")}}`
}

export interface PivotAttachmentInput {
  readonly id: string
  readonly pivot?: Readonly<Record<string, unknown>> | undefined
}

export interface PivotOperations {
  readonly attach: (
    items: ReadonlyArray<string | PivotAttachmentInput>
  ) => Effect.Effect<void, DbError | ModelError, Db>
  readonly attachMissing: (
    items: ReadonlyArray<string | PivotAttachmentInput>
  ) => Effect.Effect<{ readonly inserted: number }, DbError | ModelError, Db>
  readonly detach: (
    relatedIds?: ReadonlyArray<string> | undefined
  ) => Effect.Effect<{ readonly deleted: number }, DbError | ModelError, Db>
  readonly sync: (
    items: ReadonlyArray<string | PivotAttachmentInput>
  ) => Effect.Effect<void, DbError | ModelError, Db>
}

export interface AnyModelDefinition {
  readonly name: string
  readonly table: string
  readonly primaryKey: string
  readonly timestamps: boolean
  readonly softDeletes: boolean
  readonly hidden: ReadonlyArray<string>
  readonly schema: Schema.Codec<any, any, never, never>
  readonly fieldMetas: ReadonlyArray<FieldCodecMeta>
  readonly resolveColumn: (propOrColumn: string) => string
  readonly getRelations: () => Readonly<Record<string, RelationDescriptor>>
  readonly hydrateRow: (
    rawRow: Record<string, unknown>,
    extras?: Record<string, unknown> | undefined
  ) => Effect.Effect<AnyRow, ModelError>
  readonly serializePatch: (
    patch: Record<string, unknown>,
    dialect: SqlDialect
  ) => Effect.Effect<Record<string, unknown>, ModelError>
  readonly query: () => ModelQueryBuilder<any>
}

export class ModelQueryBuilder<Row extends AnyRow> {
  readonly model: AnyModelDefinition
  readonly state: QueryState

  constructor(model: AnyModelDefinition, state: QueryState = INITIAL_QUERY_STATE) {
    this.model = model
    this.state = state
  }

  private clone(patch: Partial<QueryState>): ModelQueryBuilder<Row> {
    return new ModelQueryBuilder<Row>(this.model, { ...this.state, ...patch })
  }

  where(column: string, opOrValue: ComparisonOp | unknown, maybeValue?: unknown): ModelQueryBuilder<Row> {
    if (arguments.length >= 3) {
      return this.whereOp(column, opOrValue as ComparisonOp, maybeValue)
    }
    return this.clone({
      wheres: [
        ...this.state.wheres,
        { tag: "cmp", column, op: "=", value: opOrValue }
      ]
    })
  }

  whereOp(column: string, op: ComparisonOp, value: unknown): ModelQueryBuilder<Row> {
    return this.clone({
      wheres: [...this.state.wheres, { tag: "cmp", column, op, value }]
    })
  }

  whereIn(column: string, values: ReadonlyArray<unknown>): ModelQueryBuilder<Row> {
    return this.clone({
      wheres: [...this.state.wheres, { tag: "in", column, values }]
    })
  }

  whereNull(column: string): ModelQueryBuilder<Row> {
    return this.clone({
      wheres: [...this.state.wheres, { tag: "null", column, negated: false }]
    })
  }

  whereNotNull(column: string): ModelQueryBuilder<Row> {
    return this.clone({
      wheres: [...this.state.wheres, { tag: "null", column, negated: true }]
    })
  }

  eqIfSome<V>(
    column: string,
    optionalValue: Option.Option<V> | V | null | undefined
  ): ModelQueryBuilder<Row> {
    const unwrapped = unwrapOptionalInput(optionalValue)
    if (unwrapped === undefined) return this
    return this.where(column, unwrapped)
  }

  containsIfSome(
    column: string,
    optionalSearch: Option.Option<string> | string | null | undefined
  ): ModelQueryBuilder<Row> {
    const unwrapped = unwrapOptionalInput(optionalSearch)
    if (unwrapped === undefined || unwrapped.length === 0) return this
    const escaped = `%${escapeLikePattern(unwrapped)}%`
    return this.clone({
      wheres: [...this.state.wheres, { tag: "likeEscaped", column, pattern: escaped }]
    })
  }

  whenSome<V>(
    optionalValue: Option.Option<V> | V | null | undefined,
    apply: (q: ModelQueryBuilder<Row>, value: V) => ModelQueryBuilder<Row>
  ): ModelQueryBuilder<Row> {
    const unwrapped = unwrapOptionalInput(optionalValue)
    if (unwrapped === undefined) return this
    return apply(this, unwrapped)
  }

  with<K extends string>(relationName: K): ModelQueryBuilder<Row & Record<K, any>> {
    return new ModelQueryBuilder(this.model, {
      ...this.state,
      eagerLoads: [...this.state.eagerLoads, { relationName, filter: null }]
    })
  }

  withWhere<K extends string>(
    relationName: K,
    filter: (q: ModelQueryBuilder<AnyRow>) => ModelQueryBuilder<AnyRow>
  ): ModelQueryBuilder<Row & Record<K, any>> {
    return new ModelQueryBuilder(this.model, {
      ...this.state,
      eagerLoads: [...this.state.eagerLoads, { relationName, filter }]
    })
  }

  withRequired<K extends string>(relationName: K): ModelQueryBuilder<Row & Record<K, any>> {
    return new ModelQueryBuilder(this.model, {
      ...this.state,
      wheres: [...this.state.wheres, { tag: "existsRelation", relationName, filter: null }],
      eagerLoads: [...this.state.eagerLoads, { relationName, filter: null }]
    })
  }

  withRequiredWhere<K extends string>(
    relationName: K,
    filter: (q: ModelQueryBuilder<AnyRow>) => ModelQueryBuilder<AnyRow>
  ): ModelQueryBuilder<Row & Record<K, any>> {
    return new ModelQueryBuilder(this.model, {
      ...this.state,
      wheres: [...this.state.wheres, { tag: "existsRelation", relationName, filter }],
      eagerLoads: [...this.state.eagerLoads, { relationName, filter }]
    })
  }

  withCount<Alias extends string = string>(
    relationName: string,
    alias?: Alias | undefined
  ): ModelQueryBuilder<Row & Record<Alias, number>> {
    const outAlias = (alias ?? `${relationName}Count`) as Alias
    return new ModelQueryBuilder(this.model, {
      ...this.state,
      countSubqueries: [
        ...this.state.countSubqueries,
        { relationName, alias: outAlias, filter: null }
      ]
    })
  }

  withCountWhere<Alias extends string>(
    relationName: string,
    alias: Alias,
    filter: (q: ModelQueryBuilder<AnyRow>) => ModelQueryBuilder<AnyRow>
  ): ModelQueryBuilder<Row & Record<Alias, number>> {
    return new ModelQueryBuilder(this.model, {
      ...this.state,
      countSubqueries: [
        ...this.state.countSubqueries,
        { relationName, alias, filter }
      ]
    })
  }

  whereVectorSimilarTo(
    column: string,
    options: VectorSimilarityOptions
  ): ModelQueryBuilder<Row> {
    return this.clone({
      vectorSearch: { column, options }
    })
  }

  orderBy(column: string, direction: "asc" | "desc" = "asc"): ModelQueryBuilder<Row> {
    return this.clone({
      orders: [...this.state.orders, { column, direction }]
    })
  }

  limit(n: number): ModelQueryBuilder<Row> {
    return this.clone({ limitVal: Math.max(0, Math.trunc(n)) })
  }

  offset(n: number): ModelQueryBuilder<Row> {
    return this.clone({ offsetVal: Math.max(0, Math.trunc(n)) })
  }

  forUpdate(options?: { readonly skipLocked?: boolean | undefined }): ModelQueryBuilder<Row> {
    return this.clone({
      lockMode: options?.skipLocked ? "update_skip_locked" : "update"
    })
  }

  lockForUpdate(options?: { readonly skipLocked?: boolean | undefined }): ModelQueryBuilder<Row> {
    return this.forUpdate(options)
  }

  lockForShare(): ModelQueryBuilder<Row> {
    return this.clone({ lockMode: "share" })
  }

  withTrashed(): ModelQueryBuilder<Row> {
    return this.clone({ includeTrashed: true })
  }

  compileWhereSql(
    dialect: SqlDialect,
    tableAlias?: string | undefined
  ): { readonly whereSql: string; readonly params: ReadonlyArray<unknown> } {
    const q = (id: string) => quoteIdentifierForDialect(dialect, id)
    const qualify = (propOrCol: string) => {
      const col = this.model.resolveColumn(propOrCol)
      return tableAlias ? `${q(tableAlias)}.${q(col)}` : `${q(this.model.table)}.${q(col)}`
    }

    const parts: Array<string> = []
    const params: Array<unknown> = []

    if (this.model.softDeletes && !this.state.includeTrashed) {
      parts.push(`${qualify("deleted_at")} IS NULL`)
    }

    for (const clause of this.state.wheres) {
      if (clause.tag === "cmp") {
        parts.push(`${qualify(clause.column)} ${clause.op} ?`)
        params.push(clause.value)
      } else if (clause.tag === "likeEscaped") {
        parts.push(`${qualify(clause.column)} LIKE ? ESCAPE '\\'`)
        params.push(clause.pattern)
      } else if (clause.tag === "in") {
        if (clause.values.length === 0) {
          parts.push("1 = 0")
        } else {
          parts.push(`${qualify(clause.column)} IN (${clause.values.map(() => "?").join(", ")})`)
          params.push(...clause.values)
        }
      } else if (clause.tag === "null") {
        parts.push(`${qualify(clause.column)} IS ${clause.negated ? "NOT NULL" : "NULL"}`)
      } else if (clause.tag === "existsRelation") {
        const sub = compileRelationCorrelationSubquery(
          this.model,
          clause.relationName,
          clause.filter,
          dialect,
          "1",
          tableAlias ?? this.model.table
        )
        parts.push(`EXISTS (${sub.sql})`)
        params.push(...sub.params)
      }
    }

    return {
      whereSql: parts.length > 0 ? `WHERE ${parts.join(" AND ")}` : "",
      params
    }
  }

  private resolveQueryVector(
    opts: VectorSimilarityOptions
  ): Effect.Effect<ReadonlyArray<number>, ModelError> {
    if (opts.vector !== undefined) {
      return Effect.succeed(Array.from(opts.vector))
    }
    if (opts.text !== undefined) {
      if (opts.embed) {
        return Effect.map(opts.embed(opts.text), (v) => Array.from(v))
      }
      return Effect.succeed(deterministicTextEmbedding(opts.text, opts.dimensions ?? 8))
    }
    return Effect.fail(
      new ModelError({
        code: "vector_error",
        model: this.model.name,
        message: "whereVectorSimilarTo requires either `vector` or `text`."
      })
    )
  }

  all(): Effect.Effect<ReadonlyArray<Row>, DbError | ModelError, Db> {
    const self = this
    return Effect.gen(function* () {
      const db = yield* Db
      const q = db.quoteIdent
      const tbl = q(self.model.table)
      const forceWriter = self.state.lockMode !== "none"

      let resolvedVec: ReadonlyArray<number> | null = null
      if (self.state.vectorSearch) {
        resolvedVec = yield* self.resolveQueryVector(self.state.vectorSearch.options)
      }

      const selectCols: Array<string> = [`${tbl}.*`]
      const selectParams: Array<unknown> = []

      for (const cnt of self.state.countSubqueries) {
        const sub = compileRelationCorrelationSubquery(
          self.model,
          cnt.relationName,
          cnt.filter,
          db.dialect,
          "COUNT(*)",
          self.model.table
        )
        selectCols.push(`(${sub.sql}) AS ${q(cnt.alias)}`)
        selectParams.push(...sub.params)
      }

      const compiledWhere = self.compileWhereSql(db.dialect)
      const whereParts: Array<string> = []
      const whereParams: Array<unknown> = [...compiledWhere.params]
      if (compiledWhere.whereSql.length > 0) {
        whereParts.push(compiledWhere.whereSql.slice("WHERE ".length))
      }

      const vecLiteral = resolvedVec ? `[${resolvedVec.join(",")}]` : null
      if (resolvedVec && db.dialect === "postgres" && self.state.vectorSearch) {
        const vecCol = `${tbl}.${q(self.model.resolveColumn(self.state.vectorSearch.column))}`
        if (self.state.vectorSearch.options.maxDistance !== undefined) {
          whereParts.push(`(${vecCol} <=> ?::vector) <= ?`)
          whereParams.push(vecLiteral, self.state.vectorSearch.options.maxDistance)
        }
      }

      const orderParts: Array<string> = []
      const orderParams: Array<unknown> = []
      if (resolvedVec && db.dialect === "postgres" && self.state.vectorSearch) {
        const vecCol = `${tbl}.${q(self.model.resolveColumn(self.state.vectorSearch.column))}`
        orderParts.push(`(${vecCol} <=> ?::vector) ASC`)
        orderParams.push(vecLiteral)
      }
      for (const ord of self.state.orders) {
        orderParts.push(
          `${tbl}.${q(self.model.resolveColumn(ord.column))} ${ord.direction.toUpperCase()}`
        )
      }

      const useInMemoryVectorFallback = resolvedVec !== null && db.dialect !== "postgres"
      let sql = `SELECT ${selectCols.join(", ")} FROM ${tbl}`
      if (whereParts.length > 0) {
        sql += ` WHERE ${whereParts.join(" AND ")}`
      }
      if (orderParts.length > 0) {
        sql += ` ORDER BY ${orderParts.join(", ")}`
      }
      if (!useInMemoryVectorFallback) {
        if (self.state.limitVal !== null) {
          sql += ` LIMIT ${self.state.limitVal}`
        }
        if (self.state.offsetVal !== null) {
          sql += ` OFFSET ${self.state.offsetVal}`
        }
      }
      if (db.dialect !== "sqlite") {
        if (self.state.lockMode === "update") sql += " FOR UPDATE"
        else if (self.state.lockMode === "update_skip_locked") sql += " FOR UPDATE SKIP LOCKED"
        else if (self.state.lockMode === "share") sql += " FOR SHARE"
      }

      const rawRows = yield* db.query<Record<string, unknown>>(
        sql,
        [...selectParams, ...whereParams, ...orderParams],
        forceWriter ? { role: "write" } : undefined
      )

      const hydrated: Array<Row> = []
      for (const raw of rawRows) {
        const extras: Record<string, unknown> = {}
        for (const cnt of self.state.countSubqueries) {
          extras[cnt.alias] = Number(raw[cnt.alias] ?? 0)
        }
        const row = yield* self.model.hydrateRow(raw, extras)
        hydrated.push(row as Row)
      }

      let finalRows = hydrated
      if (useInMemoryVectorFallback && resolvedVec && self.state.vectorSearch) {
        const colProp = self.state.vectorSearch.column
        const maxDist = self.state.vectorSearch.options.maxDistance
        const scored: Array<{ readonly row: Row; readonly dist: number }> = []
        for (const r of hydrated) {
          const rawVal = r[colProp] ?? r[camelCase(colProp)]
          const vec: ReadonlyArray<number> = Array.isArray(rawVal)
            ? (rawVal as ReadonlyArray<number>)
            : typeof rawVal === "string"
              ? (JSON.parse(rawVal) as ReadonlyArray<number>)
              : []
          const dist = cosineDistance(vec, resolvedVec)
          if (maxDist === undefined || dist <= maxDist) {
            scored.push({ row: r, dist })
          }
        }
        const pk = self.model.primaryKey
        scored.sort((a, b) => {
          if (Math.abs(a.dist - b.dist) > 1e-12) return a.dist - b.dist
          const idA = String(a.row[pk] ?? "")
          const idB = String(b.row[pk] ?? "")
          return idA < idB ? -1 : idA > idB ? 1 : 0
        })
        let sliced = scored.map((s) => s.row)
        if (self.state.offsetVal !== null) {
          sliced = sliced.slice(self.state.offsetVal)
        }
        if (self.state.limitVal !== null) {
          sliced = sliced.slice(0, self.state.limitVal)
        }
        finalRows = sliced
      }

      if (self.state.eagerLoads.length > 0 && finalRows.length > 0) {
        finalRows = (yield* executeEagerLoads(
          self.model,
          finalRows,
          self.state.eagerLoads
        )) as Array<Row>
      }

      return finalRows
    })
  }

  first(): Effect.Effect<Row | null, DbError | ModelError, Db> {
    return Effect.map(this.limit(1).all(), (rows) => rows[0] ?? null)
  }

  firstOrFail(): Effect.Effect<Row, DbError | ModelError, Db> {
    const modelName = this.model.name
    return Effect.flatMap(this.first(), (row) =>
      row !== null
        ? Effect.succeed(row)
        : Effect.fail(
            new ModelError({
              code: "not_found",
              model: modelName,
              message: `${modelName} record not found.`
            })
          )
    )
  }

  count(): Effect.Effect<number, DbError, Db> {
    const self = this
    return Effect.gen(function* () {
      const db = yield* Db
      const q = db.quoteIdent
      const compiled = self.compileWhereSql(db.dialect)
      const rows = yield* db.query<{ readonly total: number | string }>(
        `SELECT COUNT(*) AS ${q("total")} FROM ${q(self.model.table)} ${compiled.whereSql}`,
        compiled.params
      )
      return Number(rows[0]?.total ?? 0)
    })
  }

  exists(): Effect.Effect<boolean, DbError, Db> {
    return Effect.map(this.count(), (n) => n > 0)
  }

  sum(column: string): Effect.Effect<number, DbError, Db> {
    const self = this
    return Effect.gen(function* () {
      const db = yield* Db
      const q = db.quoteIdent
      const compiled = self.compileWhereSql(db.dialect)
      const sqlCol = q(self.model.resolveColumn(column))
      const rows = yield* db.query<{ readonly total: number | string | null }>(
        `SELECT COALESCE(SUM(${sqlCol}), 0) AS ${q("total")} FROM ${q(self.model.table)} ${compiled.whereSql}`,
        compiled.params
      )
      return Number(rows[0]?.total ?? 0)
    })
  }

  /**
   * Dialect-translated atomic JSON path update (`json_set` / `jsonb_set` / `JSON_SET`).
   * Unconditionally writer-pinned.
   */
  jsonSet(
    column: string,
    jsonPath: string,
    value: unknown
  ): Effect.Effect<{ readonly rowCount: number }, DbError, Db> {
    const self = this
    return Effect.gen(function* () {
      const db = yield* Db
      const q = db.quoteIdent
      const sqlCol = q(self.model.resolveColumn(column))
      const jsonEncoded = JSON.stringify(value)
      const compiledWhere = self.compileWhereSql(db.dialect)

      const setClauses: Array<string> = []
      const setParams: Array<unknown> = []

      if (db.dialect === "postgres") {
        const pgPath = toPostgresJsonPathArrayLiteral(jsonPath)
        setClauses.push(
          `${sqlCol} = jsonb_set(COALESCE(${sqlCol}::jsonb, '{}'::jsonb), '${pgPath}'::text[], ?::jsonb, true)`
        )
        setParams.push(jsonEncoded)
      } else if (db.dialect === "mysql") {
        setClauses.push(`${sqlCol} = JSON_SET(COALESCE(${sqlCol}, JSON_OBJECT()), ?, CAST(? AS JSON))`)
        setParams.push(jsonPath, jsonEncoded)
      } else {
        setClauses.push(`${sqlCol} = json_set(COALESCE(${sqlCol}, '{}'), ?, json(?))`)
        setParams.push(jsonPath, jsonEncoded)
      }

      if (self.model.timestamps) {
        const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
        setClauses.push(`${q("updated_at")} = ?`)
        setParams.push(nowIso)
      }

      const res = yield* db.exec(
        `UPDATE ${q(self.model.table)} SET ${setClauses.join(", ")} ${compiledWhere.whereSql}`,
        [...setParams, ...compiledWhere.params],
        { role: "write" }
      )
      return { rowCount: res.rowCount }
    })
  }

  updateJsonPath(
    column: string,
    jsonPath: string,
    value: unknown
  ): Effect.Effect<{ readonly rowCount: number }, DbError, Db> {
    return this.jsonSet(column, jsonPath, value)
  }

  upsert(
    rows: ReadonlyArray<Record<string, unknown>>,
    options: {
      readonly conflictColumns: ReadonlyArray<string>
      readonly updateColumns: ReadonlyArray<string>
    }
  ): Effect.Effect<{ readonly rowCount: number }, DbError | ModelError, Db> {
    const self = this
    return Effect.gen(function* () {
      if (rows.length === 0) return { rowCount: 0 }
      const db = yield* Db
      const q = db.quoteIdent
      const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()

      const serializedRows: Array<Record<string, unknown>> = []
      for (const r of rows) {
        const enriched = self.model.timestamps
          ? {
              createdAt: (r.createdAt as string | undefined) ?? nowIso,
              updatedAt: (r.updatedAt as string | undefined) ?? nowIso,
              ...r
            }
          : r
        serializedRows.push(yield* self.model.serializePatch(enriched, db.dialect))
      }

      const colNames = Object.keys(serializedRows[0]!)
      const quotedCols = colNames.map(q).join(", ")
      const valueGroups: Array<string> = []
      const params: Array<unknown> = []

      for (const sr of serializedRows) {
        valueGroups.push(`(${colNames.map(() => "?").join(", ")})`)
        for (const c of colNames) {
          params.push(sr[c] ?? null)
        }
      }

      const conflictCols = options.conflictColumns.map((c) => q(self.model.resolveColumn(c)))
      const updateCols = options.updateColumns.map((c) => self.model.resolveColumn(c))

      let sql: string
      if (db.dialect === "mysql") {
        const updates = updateCols.map((c) => `${q(c)} = VALUES(${q(c)})`).join(", ")
        sql = `INSERT INTO ${q(self.model.table)} (${quotedCols}) VALUES ${valueGroups.join(", ")} ON DUPLICATE KEY UPDATE ${updates}`
      } else {
        const updates = updateCols.map((c) => `${q(c)} = EXCLUDED.${q(c)}`).join(", ")
        sql = `INSERT INTO ${q(self.model.table)} (${quotedCols}) VALUES ${valueGroups.join(", ")} ON CONFLICT (${conflictCols.join(", ")}) DO UPDATE SET ${updates}`
      }

      const res = yield* db.exec(sql, params, { role: "write" })
      return { rowCount: res.rowCount }
    })
  }

  cursorPaginate(
    options: CursorPaginateOptions
  ): Effect.Effect<CursorPage<Row>, DbError | ModelError | CursorPaginationError, Db> {
    const self = this
    return Effect.gen(function* () {
      const db = yield* Db
      const q = db.quoteIdent
      const perPage = Math.max(1, Math.trunc(options.limit))
      const pkProp = self.model.primaryKey

      const baseSort: Array<SortColumnSpec> =
        options.sort && options.sort.length > 0
          ? [...options.sort]
          : self.state.orders.length > 0
            ? [...self.state.orders]
            : [{ column: self.model.timestamps ? "createdAt" : pkProp, direction: "desc" }]

      if (!baseSort.some((s) => self.model.resolveColumn(s.column) === self.model.resolveColumn(pkProp))) {
        baseSort.push({
          column: pkProp,
          direction: baseSort[baseSort.length - 1]?.direction ?? "desc"
        })
      }

      let cursorEnvelope: ReturnType<typeof decodeCursorToken> | null = null
      if (options.cursor !== undefined && options.cursor.length > 0) {
        cursorEnvelope = yield* Effect.try({
          try: () => decodeCursorToken(options.cursor!, baseSort, options.secretKey),
          catch: (err) => err as CursorPaginationError
        })
      }

      const tbl = q(self.model.table)
      const compiledWhere = self.compileWhereSql(db.dialect)
      const whereParts: Array<string> = []
      const params: Array<unknown> = [...compiledWhere.params]

      if (compiledWhere.whereSql.length > 0) {
        whereParts.push(compiledWhere.whereSql.slice("WHERE ".length))
      }

      if (cursorEnvelope) {
        const qualifiedCols = baseSort.map((s) => `${tbl}.${q(self.model.resolveColumn(s.column))}`)
        const dirs = baseSort.map((s) => s.direction)
        const cursorPred = compileCompositeCursorPredicate({
          qualifiedColumns: qualifiedCols,
          directions: dirs,
          cursorValues: cursorEnvelope.vals
        })
        whereParts.push(cursorPred.sql)
        params.push(...cursorPred.bindings)
      }

      const orderSql = baseSort
        .map((s) => `${tbl}.${q(self.model.resolveColumn(s.column))} ${s.direction.toUpperCase()}`)
        .join(", ")

      let sql = `SELECT ${tbl}.* FROM ${tbl}`
      if (whereParts.length > 0) {
        sql += ` WHERE ${whereParts.join(" AND ")}`
      }
      sql += ` ORDER BY ${orderSql} LIMIT ${perPage + 1}`

      const rawRows = yield* db.query<Record<string, unknown>>(sql, params)
      const hasMore = rawRows.length > perPage
      const slicedRaw = hasMore ? rawRows.slice(0, perPage) : rawRows

      let hydrated: Array<Row> = []
      for (const raw of slicedRaw) {
        hydrated.push((yield* self.model.hydrateRow(raw)) as Row)
      }
      if (self.state.eagerLoads.length > 0 && hydrated.length > 0) {
        hydrated = (yield* executeEagerLoads(
          self.model,
          hydrated,
          self.state.eagerLoads
        )) as Array<Row>
      }

      const extractSortTuple = (row: Row): ReadonlyArray<string | number | boolean | null> =>
        baseSort.map((s) => {
          const val = row[s.column] ?? row[camelCase(s.column)] ?? row[self.model.resolveColumn(s.column)]
          if (val === null || val === undefined) return null
          if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
            return val
          }
          return String(val)
        })

      const nextCursor =
        hasMore && hydrated.length > 0
          ? encodeCursorToken({
              sort: baseSort,
              values: extractSortTuple(hydrated[hydrated.length - 1]!),
              direction: "next",
              secretKey: options.secretKey
            })
          : null

      const prevCursor =
        cursorEnvelope !== null && hydrated.length > 0
          ? encodeCursorToken({
              sort: baseSort,
              values: extractSortTuple(hydrated[0]!),
              direction: "prev",
              secretKey: options.secretKey
            })
          : null

      return {
        data: hydrated,
        meta: {
          perPage,
          nextCursor,
          prevCursor,
          hasMore
        }
      } satisfies CursorPage<Row>
    })
  }

  paginate(
    options: OffsetPaginateOptions
  ): Effect.Effect<OffsetPage<Row>, DbError | ModelError, Db> {
    const self = this
    return Effect.gen(function* () {
      const page = Math.max(1, Math.trunc(options.page))
      const perPage = Math.max(1, Math.trunc(options.perPage))
      const total = yield* self.count()
      const lastPage = Math.max(1, Math.ceil(total / perPage))
      const data = yield* self
        .limit(perPage)
        .offset((page - 1) * perPage)
        .all()
      return {
        data,
        meta: {
          page,
          perPage,
          total,
          lastPage,
          hasMore: page < lastPage
        }
      }
    })
  }

  simplePaginate(
    options: OffsetPaginateOptions
  ): Effect.Effect<SimplePage<Row>, DbError | ModelError, Db> {
    const self = this
    return Effect.gen(function* () {
      const page = Math.max(1, Math.trunc(options.page))
      const perPage = Math.max(1, Math.trunc(options.perPage))
      const rows = yield* self
        .limit(perPage + 1)
        .offset((page - 1) * perPage)
        .all()
      const hasMore = rows.length > perPage
      return {
        data: hasMore ? rows.slice(0, perPage) : rows,
        meta: {
          page,
          perPage,
          hasMore
        }
      }
    })
  }
}

function compileRelationCorrelationSubquery(
  parentModel: AnyModelDefinition,
  relationName: string,
  filter: ((q: ModelQueryBuilder<AnyRow>) => ModelQueryBuilder<AnyRow>) | null,
  dialect: SqlDialect,
  selectExpr: string,
  parentAlias: string
): { readonly sql: string; readonly params: ReadonlyArray<unknown> } {
  const rel = parentModel.getRelations()[relationName]
  if (!rel) {
    throw new ModelError({
      code: "unknown_relation",
      model: parentModel.name,
      message: `Unknown relation "${relationName}" on model "${parentModel.name}".`
    })
  }
  const q = (id: string) => quoteIdentifierForDialect(dialect, id)
  const subAlias = `__rel_${snakeCase(relationName)}`

  if (rel._tag === "HasMany" || rel._tag === "HasOne") {
    const target = rel.target()
    const fkCol = target.resolveColumn(rel.foreignKey ?? foreignKeyName(parentModel.name))
    const localCol = parentModel.resolveColumn(rel.localKey ?? parentModel.primaryKey)
    const filteredQb = filter ? filter(target.query()) : target.query()
    const extra = filteredQb.compileWhereSql(dialect, subAlias)
    const conds = [`${q(subAlias)}.${q(fkCol)} = ${q(parentAlias)}.${q(localCol)}`]
    if (extra.whereSql.length > 0) {
      conds.push(extra.whereSql.slice("WHERE ".length))
    }
    return {
      sql: `SELECT ${selectExpr} FROM ${q(target.table)} ${q(subAlias)} WHERE ${conds.join(" AND ")}`,
      params: extra.params
    }
  }

  if (rel._tag === "BelongsTo") {
    const target = rel.target()
    const fkCol = parentModel.resolveColumn(rel.foreignKey ?? foreignKeyName(target.name))
    const ownerCol = target.resolveColumn(rel.ownerKey ?? target.primaryKey)
    const filteredQb = filter ? filter(target.query()) : target.query()
    const extra = filteredQb.compileWhereSql(dialect, subAlias)
    const conds = [`${q(subAlias)}.${q(ownerCol)} = ${q(parentAlias)}.${q(fkCol)}`]
    if (extra.whereSql.length > 0) {
      conds.push(extra.whereSql.slice("WHERE ".length))
    }
    return {
      sql: `SELECT ${selectExpr} FROM ${q(target.table)} ${q(subAlias)} WHERE ${conds.join(" AND ")}`,
      params: extra.params
    }
  }

  if (rel._tag === "BelongsToMany") {
    const target = rel.target()
    const pivotTbl =
      rel.pivotTable ??
      [snakeCase(parentModel.name), snakeCase(target.name)].sort().join("_")
    const foreignPivot = rel.foreignPivotKey ?? foreignKeyName(parentModel.name)
    const relatedPivot = rel.relatedPivotKey ?? foreignKeyName(target.name)
    const parentCol = parentModel.resolveColumn(rel.parentKey ?? parentModel.primaryKey)
    const relatedCol = target.resolveColumn(rel.relatedKey ?? target.primaryKey)
    const pivAlias = `__piv_${snakeCase(relationName)}`
    const filteredQb = filter ? filter(target.query()) : target.query()
    const extra = filteredQb.compileWhereSql(dialect, subAlias)
    const conds = [`${q(pivAlias)}.${q(foreignPivot)} = ${q(parentAlias)}.${q(parentCol)}`]
    if (extra.whereSql.length > 0) {
      conds.push(extra.whereSql.slice("WHERE ".length))
    }
    return {
      sql: `SELECT ${selectExpr} FROM ${q(target.table)} ${q(subAlias)} INNER JOIN ${q(pivotTbl)} ${q(pivAlias)} ON ${q(pivAlias)}.${q(relatedPivot)} = ${q(subAlias)}.${q(relatedCol)} WHERE ${conds.join(" AND ")}`,
      params: extra.params
    }
  }

  if (rel._tag === "MorphMany") {
    const target = rel.target()
    const typeCol = target.resolveColumn(rel.typeColumn ?? `${rel.morphName}_type`)
    const idCol = target.resolveColumn(rel.idColumn ?? `${rel.morphName}_id`)
    const typeVal = rel.typeValue ?? snakeCase(parentModel.name)
    const localCol = parentModel.resolveColumn(rel.localKey ?? parentModel.primaryKey)
    const filteredQb = filter ? filter(target.query()) : target.query()
    const extra = filteredQb.compileWhereSql(dialect, subAlias)
    const conds = [
      `${q(subAlias)}.${q(typeCol)} = ?`,
      `${q(subAlias)}.${q(idCol)} = ${q(parentAlias)}.${q(localCol)}`
    ]
    if (extra.whereSql.length > 0) {
      conds.push(extra.whereSql.slice("WHERE ".length))
    }
    return {
      sql: `SELECT ${selectExpr} FROM ${q(target.table)} ${q(subAlias)} WHERE ${conds.join(" AND ")}`,
      params: [typeVal, ...extra.params]
    }
  }

  if (rel._tag === "HasManyThrough") {
    const target = rel.target()
    const through = rel.through()
    const firstKey = through.resolveColumn(rel.firstKey ?? foreignKeyName(parentModel.name))
    const secondKey = target.resolveColumn(rel.secondKey ?? foreignKeyName(through.name))
    const localKey = parentModel.resolveColumn(rel.localKey ?? parentModel.primaryKey)
    const secondLocalKey = through.resolveColumn(rel.secondLocalKey ?? through.primaryKey)
    const thrAlias = `__thr_${snakeCase(relationName)}`
    const filteredQb = filter ? filter(target.query()) : target.query()
    const extra = filteredQb.compileWhereSql(dialect, subAlias)
    const conds = [`${q(thrAlias)}.${q(firstKey)} = ${q(parentAlias)}.${q(localKey)}`]
    if (extra.whereSql.length > 0) {
      conds.push(extra.whereSql.slice("WHERE ".length))
    }
    return {
      sql: `SELECT ${selectExpr} FROM ${q(target.table)} ${q(subAlias)} INNER JOIN ${q(through.table)} ${q(thrAlias)} ON ${q(subAlias)}.${q(secondKey)} = ${q(thrAlias)}.${q(secondLocalKey)} WHERE ${conds.join(" AND ")}`,
      params: extra.params
    }
  }

  throw new ModelError({
    code: "invalid_relation_op",
    model: parentModel.name,
    message: `Existence/count subquery is not supported on polymorphic morphTo relation "${relationName}".`
  })
}

function readRowProp(row: AnyRow, propOrColumn: string): unknown {
  if (propOrColumn in row) return row[propOrColumn]
  const camel = camelCase(propOrColumn)
  if (camel in row) return row[camel]
  const snaked = snakeCase(propOrColumn)
  return row[snaked]
}

function executeEagerLoads(
  parentModel: AnyModelDefinition,
  rows: ReadonlyArray<AnyRow>,
  loads: ReadonlyArray<EagerLoadSpec>
): Effect.Effect<ReadonlyArray<AnyRow>, DbError | ModelError, Db> {
  return Effect.gen(function* () {
    const db = yield* Db
    const q = db.quoteIdent
    const relations = parentModel.getRelations()
    const working = rows.map((r) => ({ ...r }))

    for (const spec of loads) {
      const rel = relations[spec.relationName]
      if (!rel) {
        return yield* new ModelError({
          code: "unknown_relation",
          model: parentModel.name,
          message: `Unknown relation "${spec.relationName}" on model "${parentModel.name}".`
        })
      }

      if (rel._tag === "BelongsTo") {
        const target = rel.target()
        const fkProp = rel.foreignKey ?? camelCase(foreignKeyName(target.name))
        const ownerProp = rel.ownerKey ?? target.primaryKey
        const fkValues = [
          ...new Set(
            working
              .map((r) => readRowProp(r, fkProp))
              .filter((v): v is string | number => v !== null && v !== undefined)
          )
        ]
        if (fkValues.length === 0) {
          for (const r of working) r[spec.relationName] = null
          continue
        }
        let qb = target.query().whereIn(ownerProp, fkValues)
        if (spec.filter) qb = spec.filter(qb)
        const relatedRows = yield* qb.all()
        const byOwner = new Map<unknown, AnyRow>()
        for (const relRow of relatedRows) {
          byOwner.set(readRowProp(relRow, ownerProp), relRow)
        }
        for (const r of working) {
          const fkVal = readRowProp(r, fkProp)
          r[spec.relationName] = fkVal !== undefined && fkVal !== null ? (byOwner.get(fkVal) ?? null) : null
        }
        continue
      }

      if (rel._tag === "HasOne" || rel._tag === "HasMany") {
        const target = rel.target()
        const localProp = rel.localKey ?? parentModel.primaryKey
        const fkProp = rel.foreignKey ?? camelCase(foreignKeyName(parentModel.name))
        const parentIds = [
          ...new Set(
            working
              .map((r) => readRowProp(r, localProp))
              .filter((v): v is string | number => v !== null && v !== undefined)
          )
        ]
        if (parentIds.length === 0) {
          for (const r of working) {
            r[spec.relationName] = rel._tag === "HasOne" ? null : []
          }
          continue
        }
        // Apply per-parent limit properly when filter specifies `.limit(N)`
        let baseQb = target.query().whereIn(fkProp, parentIds)
        const filterLimit = spec.filter ? spec.filter(target.query()).state.limitVal : null
        if (spec.filter) {
          const withoutGlobalLimit = new ModelQueryBuilder(target, {
            ...spec.filter(baseQb).state,
            limitVal: null
          })
          baseQb = withoutGlobalLimit
        }
        const childRows = yield* baseQb.all()
        const grouped = new Map<unknown, Array<AnyRow>>()
        for (const child of childRows) {
          const key = readRowProp(child, fkProp)
          let list = grouped.get(key)
          if (!list) {
            list = []
            grouped.set(key, list)
          }
          if (filterLimit === null || list.length < filterLimit) {
            list.push(child)
          }
        }
        for (const r of working) {
          const pid = readRowProp(r, localProp)
          const matches = grouped.get(pid) ?? []
          r[spec.relationName] = rel._tag === "HasOne" ? (matches[0] ?? null) : matches
        }
        continue
      }

      if (rel._tag === "BelongsToMany") {
        const target = rel.target()
        const pivotTbl =
          rel.pivotTable ??
          [snakeCase(parentModel.name), snakeCase(target.name)].sort().join("_")
        const foreignPivot = rel.foreignPivotKey ?? foreignKeyName(parentModel.name)
        const relatedPivot = rel.relatedPivotKey ?? foreignKeyName(target.name)
        const parentProp = rel.parentKey ?? parentModel.primaryKey
        const relatedCol = target.resolveColumn(rel.relatedKey ?? target.primaryKey)
        const parentIds = [
          ...new Set(
            working
              .map((r) => readRowProp(r, parentProp))
              .filter((v): v is string | number => v !== null && v !== undefined)
          )
        ]
        if (parentIds.length === 0) {
          for (const r of working) r[spec.relationName] = []
          continue
        }

        const extraPivotCols = (rel.pivotColumns ?? []).map(
          (pc) => `, __piv.${q(pc)} AS ${q(`__pivot_${pc}`)}`
        )
        const filteredQb = spec.filter ? spec.filter(target.query()) : target.query()
        const extraWhere = filteredQb.compileWhereSql(db.dialect, target.table)
        const conds = [
          `__piv.${q(foreignPivot)} IN (${parentIds.map(() => "?").join(", ")})`
        ]
        if (extraWhere.whereSql.length > 0) {
          conds.push(extraWhere.whereSql.slice("WHERE ".length))
        }

        const sql = `SELECT ${q(target.table)}.*, __piv.${q(foreignPivot)} AS ${q("__pivot_parent_id")}${extraPivotCols.join("")} FROM ${q(target.table)} INNER JOIN ${q(pivotTbl)} __piv ON __piv.${q(relatedPivot)} = ${q(target.table)}.${q(relatedCol)} WHERE ${conds.join(" AND ")}`
        const joinedRows = yield* db.query<Record<string, unknown>>(sql, [
          ...parentIds,
          ...extraWhere.params
        ])

        const grouped = new Map<unknown, Array<AnyRow>>()
        for (const raw of joinedRows) {
          const parentKeyVal = raw.__pivot_parent_id
          const pivotMeta: Record<string, unknown> = {}
          for (const pc of rel.pivotColumns ?? []) {
            pivotMeta[pc] = raw[`__pivot_${pc}`]
          }
          const hydratedTarget = yield* target.hydrateRow(
            raw,
            (rel.pivotColumns?.length ?? 0) > 0 ? { pivot: pivotMeta } : undefined
          )
          let list = grouped.get(parentKeyVal)
          if (!list) {
            list = []
            grouped.set(parentKeyVal, list)
          }
          list.push(hydratedTarget)
        }
        for (const r of working) {
          r[spec.relationName] = grouped.get(readRowProp(r, parentProp)) ?? []
        }
        continue
      }

      if (rel._tag === "HasManyThrough") {
        const target = rel.target()
        const through = rel.through()
        const firstKey = through.resolveColumn(rel.firstKey ?? foreignKeyName(parentModel.name))
        const secondKey = target.resolveColumn(rel.secondKey ?? foreignKeyName(through.name))
        const localProp = rel.localKey ?? parentModel.primaryKey
        const secondLocal = through.resolveColumn(rel.secondLocalKey ?? through.primaryKey)
        const parentIds = [
          ...new Set(
            working
              .map((r) => readRowProp(r, localProp))
              .filter((v): v is string | number => v !== null && v !== undefined)
          )
        ]
        if (parentIds.length === 0) {
          for (const r of working) r[spec.relationName] = []
          continue
        }
        const filteredQb = spec.filter ? spec.filter(target.query()) : target.query()
        const extraWhere = filteredQb.compileWhereSql(db.dialect, target.table)
        const conds = [
          `__thr.${q(firstKey)} IN (${parentIds.map(() => "?").join(", ")})`
        ]
        if (extraWhere.whereSql.length > 0) {
          conds.push(extraWhere.whereSql.slice("WHERE ".length))
        }
        const sql = `SELECT ${q(target.table)}.*, __thr.${q(firstKey)} AS ${q("__through_parent_id")} FROM ${q(target.table)} INNER JOIN ${q(through.table)} __thr ON ${q(target.table)}.${q(secondKey)} = __thr.${q(secondLocal)} WHERE ${conds.join(" AND ")}`
        const rawRows = yield* db.query<Record<string, unknown>>(sql, [
          ...parentIds,
          ...extraWhere.params
        ])
        const grouped = new Map<unknown, Array<AnyRow>>()
        for (const raw of rawRows) {
          const pid = raw.__through_parent_id
          const hydratedTarget = yield* target.hydrateRow(raw)
          let list = grouped.get(pid)
          if (!list) {
            list = []
            grouped.set(pid, list)
          }
          list.push(hydratedTarget)
        }
        for (const r of working) {
          r[spec.relationName] = grouped.get(readRowProp(r, localProp)) ?? []
        }
        continue
      }

      if (rel._tag === "MorphMany") {
        const target = rel.target()
        const typeProp = rel.typeColumn ?? `${rel.morphName}Type`
        const idProp = rel.idColumn ?? `${rel.morphName}Id`
        const typeVal = rel.typeValue ?? snakeCase(parentModel.name)
        const localProp = rel.localKey ?? parentModel.primaryKey
        const parentIds = [
          ...new Set(
            working
              .map((r) => readRowProp(r, localProp))
              .filter((v): v is string | number => v !== null && v !== undefined)
          )
        ]
        if (parentIds.length === 0) {
          for (const r of working) r[spec.relationName] = []
          continue
        }
        let qb = target.query().where(typeProp, typeVal).whereIn(idProp, parentIds)
        if (spec.filter) qb = spec.filter(qb)
        const childRows = yield* qb.all()
        const grouped = new Map<unknown, Array<AnyRow>>()
        for (const child of childRows) {
          const pid = readRowProp(child, idProp)
          let list = grouped.get(pid)
          if (!list) {
            list = []
            grouped.set(pid, list)
          }
          list.push(child)
        }
        for (const r of working) {
          r[spec.relationName] = grouped.get(readRowProp(r, localProp)) ?? []
        }
        continue
      }

      if (rel._tag === "MorphTo") {
        const byType = new Map<string, Array<unknown>>()
        for (const r of working) {
          const tVal = String(readRowProp(r, rel.typeColumn) ?? "")
          const idVal = readRowProp(r, rel.idColumn)
          if (tVal && idVal !== null && idVal !== undefined) {
            let ids = byType.get(tVal)
            if (!ids) {
              ids = []
              byType.set(tVal, ids)
            }
            if (!ids.includes(idVal)) ids.push(idVal)
          }
        }
        const resolvedByTypeAndId = new Map<string, AnyRow>()
        for (const [tVal, ids] of byType.entries()) {
          const targetFactory = rel.targets[tVal]
          if (!targetFactory) continue
          const target = targetFactory()
          let qb = target.query().whereIn(target.primaryKey, ids)
          if (spec.filter) qb = spec.filter(qb)
          const fetched = yield* qb.all()
          for (const item of fetched) {
            resolvedByTypeAndId.set(`${tVal}:${String(readRowProp(item, target.primaryKey))}`, item)
          }
        }
        for (const r of working) {
          const tVal = String(readRowProp(r, rel.typeColumn) ?? "")
          const idVal = readRowProp(r, rel.idColumn)
          r[spec.relationName] =
            resolvedByTypeAndId.get(`${tVal}:${String(idVal)}`) ?? null
        }
      }
    }

    return working
  })
}

export interface DefineModelOptions<S extends Schema.Codec<any, any, never, never>> {
  readonly table?: string | undefined
  readonly primaryKey?: string | undefined
  readonly timestamps?: boolean | undefined
  readonly softDeletes?: boolean | undefined
  readonly hidden?: ReadonlyArray<string> | undefined
  readonly columnMap?: Readonly<Record<string, string>> | undefined
  readonly schema: S
  readonly relations?: ((rel: RelationDSL) => Readonly<Record<string, RelationDescriptor>>) | undefined
}

export interface DefinedModel<Row extends AnyRow> extends AnyModelDefinition {
  readonly query: () => ModelQueryBuilder<Row>
  readonly create: (
    input: Partial<Row> & Record<string, unknown>
  ) => Effect.Effect<Row, DbError | ModelError, Db>
  readonly insertMany: (
    inputs: ReadonlyArray<Partial<Row> & Record<string, unknown>>
  ) => Effect.Effect<ReadonlyArray<Row>, DbError | ModelError, Db>
  readonly find: (id: string | number) => Effect.Effect<Row | null, DbError | ModelError, Db>
  readonly findOrFail: (id: string | number) => Effect.Effect<Row, DbError | ModelError, Db>
  readonly update: (
    id: string | number,
    patch: Partial<Row> & Record<string, unknown>
  ) => Effect.Effect<Row, DbError | ModelError, Db>
  readonly destroy: (id: string | number) => Effect.Effect<{ readonly deleted: boolean }, DbError, Db>
  readonly fresh: (idOrRow: string | number | Row) => Effect.Effect<Row, DbError | ModelError, Db>
  readonly refresh: (row: Row) => Effect.Effect<Row, DbError | ModelError, Db>
  readonly toPublic: (row: Row) => Partial<Row>
  readonly load: <K extends string>(
    rows: ReadonlyArray<Row>,
    relationName: K
  ) => Effect.Effect<ReadonlyArray<Row & Record<K, any>>, DbError | ModelError, Db>
  readonly loadWhere: <K extends string>(
    rows: ReadonlyArray<Row>,
    relationName: K,
    filter: (q: ModelQueryBuilder<AnyRow>) => ModelQueryBuilder<AnyRow>
  ) => Effect.Effect<ReadonlyArray<Row & Record<K, any>>, DbError | ModelError, Db>
  readonly pivot: (parentId: string | number, relationName: string) => PivotOperations
}

export function defineModel<S extends Schema.Codec<any, any, never, never>>(
  modelName: string,
  options: DefineModelOptions<S>
): DefinedModel<Schema.Schema.Type<S>> {
  type Row = Schema.Schema.Type<S>
  const resolvedTable = options.table ?? tableName(modelName)
  const primaryKey = options.primaryKey ?? "id"
  const timestamps = options.timestamps ?? true
  const softDeletes = options.softDeletes ?? false
  const hidden = options.hidden ?? []
  const fieldMetas = introspectStructFields(options.schema, options.columnMap)
  const propToCol = new Map<string, string>()
  for (const fm of fieldMetas) {
    propToCol.set(fm.propName, fm.sqlColumn)
    propToCol.set(fm.sqlColumn, fm.sqlColumn)
  }

  let cachedRelations: Readonly<Record<string, RelationDescriptor>> | null = null
  const getRelations = (): Readonly<Record<string, RelationDescriptor>> => {
    if (!cachedRelations) {
      cachedRelations = options.relations ? options.relations(relationDsl) : {}
    }
    return cachedRelations
  }

  const resolveColumn = (propOrColumn: string): string =>
    propToCol.get(propOrColumn) ?? options.columnMap?.[propOrColumn] ?? snakeCase(propOrColumn)

  const schemaFieldsRecord = (
    options.schema as unknown as {
      readonly fields?: Readonly<
        Record<string, { readonly ast?: Parameters<typeof astContainsTag>[0] }>
      >
    }
  ).fields
  const booleanProps = new Set<string>()
  for (const fm of fieldMetas) {
    if (
      fm.astTag === "Boolean" ||
      (!fm.hasEncoding && astContainsTag(schemaFieldsRecord?.[fm.propName]?.ast, "Boolean"))
    ) {
      booleanProps.add(fm.propName)
    }
  }
  const decodeRowSync = Schema.decodeUnknownSync(options.schema)

  const hydrateRow = (
    rawRow: Record<string, unknown>,
    extras?: Record<string, unknown> | undefined
  ): Effect.Effect<AnyRow, ModelError> =>
    Effect.try({
      try: () => {
        const candidate: Record<string, unknown> = {}
        for (const fm of fieldMetas) {
          let val =
            rawRow[fm.propName] !== undefined ? rawRow[fm.propName] : rawRow[fm.sqlColumn]

          if (val !== null && val !== undefined) {
            if (booleanProps.has(fm.propName)) {
              if (val === 0 || val === "0" || val === "f") val = false
              else if (val === 1 || val === "1" || val === "t") val = true
            }
            if (fm.isTimestampLike) {
              val = normalizeCanonicalIsoUtc(val)
            }
            if (fm.hasEncoding && typeof val === "object" && !(val instanceof Uint8Array)) {
              val = JSON.stringify(val)
            } else if (
              !fm.hasEncoding &&
              (fm.isVectorArray || fm.astTag === "Objects") &&
              typeof val === "string"
            ) {
              const trimmed = val.trim()
              if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
                try {
                  val = JSON.parse(trimmed)
                } catch {
                  // leave raw string for Schema error reporting
                }
              }
            }
          }
          candidate[fm.propName] = val === undefined ? null : val
        }

        const decoded = decodeRowSync(candidate)
        if (extras && Object.keys(extras).length > 0) {
          return { ...(decoded as Record<string, unknown>), ...extras }
        }
        return decoded as AnyRow
      },
      catch: (cause) =>
        new ModelError({
          code: "decode_failed",
          model: modelName,
          message: `Failed decoding ${modelName} row: ${String(cause)}`,
          cause
        })
    })

  const serializePatch = (
    patch: Record<string, unknown>,
    dialect: SqlDialect
  ): Effect.Effect<Record<string, unknown>, ModelError> =>
    Effect.sync(() => {
      const sqlRecord: Record<string, unknown> = {}
      for (const [key, rawVal] of Object.entries(patch)) {
        if (rawVal === undefined) continue
        const meta = fieldMetas.find((m) => m.propName === key || m.sqlColumn === key)
        const colName = meta?.sqlColumn ?? resolveColumn(key)
        let dbVal: unknown = rawVal
        if (rawVal !== null) {
          if (meta?.isTimestampLike) {
            dbVal = normalizeCanonicalIsoUtc(rawVal)
          } else if (meta?.isVectorArray && Array.isArray(rawVal)) {
            dbVal = `[${rawVal.join(",")}]`
          } else if (
            typeof rawVal === "object" &&
            !(rawVal instanceof Date) &&
            !(rawVal instanceof Uint8Array) &&
            !(rawVal instanceof Float32Array)
          ) {
            dbVal = JSON.stringify(rawVal)
          } else if (typeof rawVal === "boolean" && dialect !== "postgres") {
            dbVal = rawVal ? 1 : 0
          }
        }
        sqlRecord[colName] = dbVal
      }
      return sqlRecord
    })

  const modelDef: DefinedModel<Row> = {
    name: modelName,
    table: resolvedTable,
    primaryKey,
    timestamps,
    softDeletes,
    hidden,
    schema: options.schema,
    fieldMetas,
    resolveColumn,
    getRelations,
    hydrateRow,
    serializePatch,
    query: () => new ModelQueryBuilder<Row>(modelDef),

    create: Effect.fn(`Model(${modelName}).create`)(function* (input) {
      const db = yield* Db
      const q = db.quoteIdent
      const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
      const withTs: Record<string, unknown> = timestamps
        ? {
            createdAt: (input.createdAt as string | undefined) ?? nowIso,
            updatedAt: (input.updatedAt as string | undefined) ?? nowIso,
            ...(softDeletes && !("deletedAt" in input) ? { deletedAt: null } : {}),
            ...input
          }
        : { ...input }

      const sqlMap = yield* serializePatch(withTs, db.dialect)
      const cols = Object.keys(sqlMap)
      const vals = cols.map((c) => sqlMap[c])
      const sql = `INSERT INTO ${q(resolvedTable)} (${cols.map(q).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`
      yield* db.exec(sql, vals, { role: "write" })

      const pkVal = withTs[primaryKey] ?? sqlMap[resolveColumn(primaryKey)]
      if (pkVal !== undefined && pkVal !== null) {
        return yield* modelDef.fresh(pkVal as string | number)
      }
      return (yield* hydrateRow(withTs)) as Row
    }),

    insertMany: Effect.fn(`Model(${modelName}).insertMany`)(function* (inputs) {
      if (inputs.length === 0) return []
      const db = yield* Db
      const q = db.quoteIdent
      const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
      const serializedList: Array<Record<string, unknown>> = []
      const hydratedList: Array<Row> = []

      for (const item of inputs) {
        const withTs: Record<string, unknown> = timestamps
          ? {
              createdAt: (item.createdAt as string | undefined) ?? nowIso,
              updatedAt: (item.updatedAt as string | undefined) ?? nowIso,
              ...(softDeletes && !("deletedAt" in item) ? { deletedAt: null } : {}),
              ...item
            }
          : { ...item }
        serializedList.push(yield* serializePatch(withTs, db.dialect))
        hydratedList.push((yield* hydrateRow(withTs)) as Row)
      }

      const cols = Object.keys(serializedList[0]!)
      const params: Array<unknown> = []
      const groups: Array<string> = []
      for (const sr of serializedList) {
        groups.push(`(${cols.map(() => "?").join(", ")})`)
        for (const c of cols) params.push(sr[c] ?? null)
      }
      yield* db.exec(
        `INSERT INTO ${q(resolvedTable)} (${cols.map(q).join(", ")}) VALUES ${groups.join(", ")}`,
        params,
        { role: "write" }
      )
      return hydratedList
    }),

    find: Effect.fn(`Model(${modelName}).find`)(function* (id) {
      return yield* modelDef.query().where(primaryKey, id).first()
    }),

    findOrFail: Effect.fn(`Model(${modelName}).findOrFail`)(function* (id) {
      return yield* modelDef.query().where(primaryKey, id).firstOrFail()
    }),

    update: Effect.fn(`Model(${modelName}).update`)(function* (id, patch) {
      const db = yield* Db
      const q = db.quoteIdent
      const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
      const withTs: Record<string, unknown> = timestamps
        ? { updatedAt: nowIso, ...patch }
        : { ...patch }
      const sqlMap = yield* serializePatch(withTs, db.dialect)
      const cols = Object.keys(sqlMap)
      if (cols.length > 0) {
        const setSql = cols.map((c) => `${q(c)} = ?`).join(", ")
        const params = [...cols.map((c) => sqlMap[c]), id]
        yield* db.exec(
          `UPDATE ${q(resolvedTable)} SET ${setSql} WHERE ${q(resolveColumn(primaryKey))} = ?`,
          params,
          { role: "write" }
        )
      }
      return yield* modelDef.fresh(id)
    }),

    destroy: Effect.fn(`Model(${modelName}).destroy`)(function* (id) {
      const db = yield* Db
      const q = db.quoteIdent
      const pkCol = q(resolveColumn(primaryKey))
      if (softDeletes) {
        const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
        const res = yield* db.exec(
          `UPDATE ${q(resolvedTable)} SET ${q("deleted_at")} = ? WHERE ${pkCol} = ?`,
          [nowIso, id],
          { role: "write" }
        )
        return { deleted: res.rowCount > 0 }
      }
      const res = yield* db.exec(
        `DELETE FROM ${q(resolvedTable)} WHERE ${pkCol} = ?`,
        [id],
        { role: "write" }
      )
      return { deleted: res.rowCount > 0 }
    }),

    // Unconditionally writer-pinned reload (`fresh` & `refresh`)
    fresh: Effect.fn(`Model(${modelName}).fresh`)(function* (idOrRow) {
      const db = yield* Db
      const id =
        typeof idOrRow === "object" && idOrRow !== null
          ? (idOrRow[primaryKey] as string | number)
          : idOrRow
      return yield* db.withWriter(
        modelDef.query().withTrashed().where(primaryKey, id).firstOrFail()
      )
    }),

    refresh: Effect.fn(`Model(${modelName}).refresh`)(function* (row) {
      return yield* modelDef.fresh(row)
    }),

    toPublic(row) {
      const hiddenSet = new Set(hidden)
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(row)) {
        if (!hiddenSet.has(k)) {
          out[k] = v
        }
      }
      return out as Partial<Row>
    },

    load: Effect.fn(`Model(${modelName}).load`)(function* (rows, relationName) {
      if (rows.length === 0) return []
      return (yield* executeEagerLoads(modelDef, rows, [
        { relationName, filter: null }
      ])) as ReadonlyArray<Row & Record<typeof relationName, any>>
    }),

    loadWhere: Effect.fn(`Model(${modelName}).loadWhere`)(function* (rows, relationName, filter) {
      if (rows.length === 0) return []
      return (yield* executeEagerLoads(modelDef, rows, [
        { relationName, filter }
      ])) as ReadonlyArray<Row & Record<typeof relationName, any>>
    }),

    pivot(parentId, relationName): PivotOperations {
      const resolveBelongsToMany = (): Effect.Effect<BelongsToManyDescriptor, ModelError> => {
        const rel = getRelations()[relationName]
        if (!rel || rel._tag !== "BelongsToMany") {
          return Effect.fail(
            new ModelError({
              code: "invalid_relation_op",
              model: modelName,
              message: `Relation "${relationName}" on "${modelName}" is not a belongsToMany association.`
            })
          )
        }
        return Effect.succeed(rel)
      }

      const normalizeItems = (
        items: ReadonlyArray<string | PivotAttachmentInput>
      ): ReadonlyArray<PivotAttachmentInput> =>
        items.map((it) => (typeof it === "string" ? { id: it } : it))

      return {
        attach: (items) =>
          Effect.gen(function* () {
            if (items.length === 0) return
            const rel = yield* resolveBelongsToMany()
            const db = yield* Db
            const q = db.quoteIdent
            const target = rel.target()
            const pivotTbl =
              rel.pivotTable ?? [snakeCase(modelName), snakeCase(target.name)].sort().join("_")
            const fkPivot = rel.foreignPivotKey ?? foreignKeyName(modelName)
            const rkPivot = rel.relatedPivotKey ?? foreignKeyName(target.name)

            for (const entry of normalizeItems(items)) {
              const extraEntries = Object.entries(entry.pivot ?? {})
              const cols = [fkPivot, rkPivot, ...extraEntries.map(([k]) => k)]
              const vals = [parentId, entry.id, ...extraEntries.map(([, v]) => v)]
              yield* db.exec(
                `INSERT INTO ${q(pivotTbl)} (${cols.map(q).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
                vals,
                { role: "write" }
              )
            }
          }),

        attachMissing: (items) =>
          Effect.gen(function* () {
            if (items.length === 0) return { inserted: 0 }
            const rel = yield* resolveBelongsToMany()
            const db = yield* Db
            const q = db.quoteIdent
            const target = rel.target()
            const pivotTbl =
              rel.pivotTable ?? [snakeCase(modelName), snakeCase(target.name)].sort().join("_")
            const fkPivot = rel.foreignPivotKey ?? foreignKeyName(modelName)
            const rkPivot = rel.relatedPivotKey ?? foreignKeyName(target.name)

            let inserted = 0
            for (const entry of normalizeItems(items)) {
              const extraEntries = Object.entries(entry.pivot ?? {})
              const cols = [fkPivot, rkPivot, ...extraEntries.map(([k]) => k)]
              const vals = [parentId, entry.id, ...extraEntries.map(([, v]) => v)]
              let sql: string
              if (db.dialect === "mysql") {
                sql = `INSERT IGNORE INTO ${q(pivotTbl)} (${cols.map(q).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`
              } else {
                sql = `INSERT INTO ${q(pivotTbl)} (${cols.map(q).join(", ")}) VALUES (${cols.map(() => "?").join(", ")}) ON CONFLICT (${q(fkPivot)}, ${q(rkPivot)}) DO NOTHING`
              }
              const res = yield* db.exec(sql, vals, { role: "write" })
              inserted += res.rowCount
            }
            return { inserted }
          }),

        detach: (relatedIds) =>
          Effect.gen(function* () {
            const rel = yield* resolveBelongsToMany()
            const db = yield* Db
            const q = db.quoteIdent
            const target = rel.target()
            const pivotTbl =
              rel.pivotTable ?? [snakeCase(modelName), snakeCase(target.name)].sort().join("_")
            const fkPivot = rel.foreignPivotKey ?? foreignKeyName(modelName)
            const rkPivot = rel.relatedPivotKey ?? foreignKeyName(target.name)

            if (!relatedIds || relatedIds.length === 0) {
              const res = yield* db.exec(
                `DELETE FROM ${q(pivotTbl)} WHERE ${q(fkPivot)} = ?`,
                [parentId],
                { role: "write" }
              )
              return { deleted: res.rowCount }
            }
            const res = yield* db.exec(
              `DELETE FROM ${q(pivotTbl)} WHERE ${q(fkPivot)} = ? AND ${q(rkPivot)} IN (${relatedIds.map(() => "?").join(", ")})`,
              [parentId, ...relatedIds],
              { role: "write" }
            )
            return { deleted: res.rowCount }
          }),

        sync: (items) =>
          Effect.gen(function* () {
            const db = yield* Db
            const normalized = normalizeItems(items)
            yield* db.transaction(
              Effect.gen(function* () {
                const ops = modelDef.pivot(parentId, relationName)
                yield* ops.detach()
                yield* ops.attachMissing(normalized)
              })
            )
          })
      }
    }
  }

  return modelDef
}

export const Model = {
  define: defineModel
} as const

export declare namespace Model {
  export type Row<M extends { readonly schema: Schema.Codec<any, any, never, never> }> =
    Schema.Schema.Type<M["schema"]>
}
