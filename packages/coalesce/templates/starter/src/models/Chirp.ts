import { Db, type DbError, Policy } from "@openagentsinc/coalesce/server"
import { Effect, Schema } from "effect"

export const ChirpSchema = Schema.Struct({
  id: Schema.String,
  authorId: Schema.String,
  authorHandle: Schema.String,
  body: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(280))),
  createdAt: Schema.String,
  updatedAt: Schema.String
})

export type ChirpRecord = Schema.Schema.Type<typeof ChirpSchema>

interface ChirpSqlRow {
  readonly id: string
  readonly author_id: string
  readonly author_handle: string
  readonly body: string
  readonly created_at: string
  readonly updated_at: string
}

const mapChirpRow = (row: ChirpSqlRow): ChirpRecord => ({
  id: row.id,
  authorId: row.author_id,
  authorHandle: row.author_handle,
  body: row.body,
  createdAt: row.created_at,
  updatedAt: row.updated_at
})

export const listChirps = (limit = 25): Effect.Effect<ReadonlyArray<ChirpRecord>, DbError, Db> =>
  Effect.gen(function* () {
    const db = yield* Db
    const rows = yield* db.query<ChirpSqlRow>(
      "SELECT id, author_id, author_handle, body, created_at, updated_at FROM chirps ORDER BY created_at DESC, id DESC LIMIT ?",
      [limit]
    )
    return rows.map(mapChirpRow)
  })

export const findChirpById = (id: string): Effect.Effect<ChirpRecord | null, DbError, Db> =>
  Effect.gen(function* () {
    const db = yield* Db
    const rows = yield* db.query<ChirpSqlRow>(
      "SELECT id, author_id, author_handle, body, created_at, updated_at FROM chirps WHERE id = ? LIMIT 1",
      [id]
    )
    return rows[0] ? mapChirpRow(rows[0]) : null
  })

export const insertChirp = (record: ChirpRecord): Effect.Effect<ChirpRecord, DbError, Db> =>
  Effect.gen(function* () {
    const db = yield* Db
    yield* db.exec(
      "INSERT INTO chirps (id, author_id, author_handle, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      [
        record.id,
        record.authorId,
        record.authorHandle,
        record.body,
        record.createdAt,
        record.updatedAt
      ]
    )
    return record
  })

export const deleteChirpById = (id: string): Effect.Effect<void, DbError, Db> =>
  Effect.gen(function* () {
    const db = yield* Db
    yield* db.exec("DELETE FROM chirps WHERE id = ?", [id])
  })

export const ChirpPolicy = Policy.define<
  { readonly id: string } | null | undefined,
  ChirpRecord
>("Chirp", {
  view: () => Effect.succeed(true),
  create: (actor) => Effect.succeed(actor !== null && actor !== undefined),
  update: (actor, chirp) => Effect.succeed(actor?.id === chirp.authorId),
  delete: (actor, chirp) => Effect.succeed(actor?.id === chirp.authorId)
})
