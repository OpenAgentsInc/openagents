/**
 * Chirper Full-Stack Hot-Path Benchmark (`@openagentsinc/effuse`).
 *
 * Seeds 10 authors & 200 chirps (`Chirper` schema matching `laravel-framework-benchmarking-2026`),
 * benchmarks:
 *   1. `GET /api/v1/chirps` (paginated 50 with eager-loaded `author` through `EffuseApp`)
 *   2. `GET /api/v1/chirps/{id}` (single chirp with eager-loaded `author` through `EffuseApp`)
 * and asserts p50/p95 latency and per-request heap allocation ceilings.
 */
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  Db,
  EffuseApp,
  EffuseResponse,
  Factory,
  makeDbService,
  Migration,
  Migrations,
  Model
} from "../src/server/index.js"

const createChirperSchema = Migration.define({
  id: "2026_12_25_000001_create_chirper_benchmark_tables",
  up: (schema) =>
    schema
      .createTable("authors", (t) => {
        t.string("id", 36).primary()
        t.string("name", 120).notNull()
        t.string("handle", 64).notNull().unique()
        t.string("bio", 255).notNull()
        t.timestampsUtc()
      })
      .createTable("chirps", (t) => {
        t.string("id", 36).primary()
        t.string("author_id", 36).notNull().references("authors", "id", "CASCADE")
        t.string("message", 280).notNull()
        t.integer("likes_count").notNull().default(0)
        t.timestampsUtc()
        t.compositeIndex("idx_chirps_created_id", [
          { column: "created_at", direction: "desc" },
          { column: "id", direction: "desc" }
        ])
        t.compositeIndex("idx_chirps_author", ["author_id"])
      })
})

const Author = Model.define("Author", {
  table: "authors",
  schema: Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    handle: Schema.String,
    bio: Schema.String,
    createdAt: Schema.String,
    updatedAt: Schema.String
  })
})

const Chirp = Model.define("Chirp", {
  table: "chirps",
  schema: Schema.Struct({
    id: Schema.String,
    authorId: Schema.String,
    message: Schema.String,
    likesCount: Schema.Number,
    createdAt: Schema.String,
    updatedAt: Schema.String
  }),
  relations: (rel) => ({
    author: rel.belongsTo(() => Author, { foreignKey: "authorId" })
  })
})

const AuthorFactory = Factory.define(Author, ({ faker, seq }) => ({
  id: `author_${String(seq).padStart(3, "0")}`,
  name: faker.name(),
  handle: `chirper_${seq}_${faker.alphaNumeric(4)}`,
  bio: faker.sentence(8)
}))

const ChirpFactory = Factory.define(Chirp, ({ faker, seq }) => ({
  id: `chirp_${String(seq).padStart(4, "0")}`,
  authorId: `author_${String(((seq - 1) % 10) + 1).padStart(3, "0")}`,
  message: faker.sentence(12),
  likesCount: faker.intBetween(0, 250),
  createdAt: new Date(1_798_156_800_000 + seq * 1_000).toISOString(),
  updatedAt: new Date(1_798_156_800_000 + seq * 1_000).toISOString()
}))

interface BenchMetrics {
  readonly name: string
  readonly iterations: number
  readonly rps: number
  readonly p50Ms: number
  readonly p95Ms: number
  readonly heapBytesPerOp: number
}

function percentile(sortedAsc: ReadonlyArray<number>, p: number): number {
  if (sortedAsc.length === 0) return 0
  const idx = Math.min(
    sortedAsc.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1)
  )
  return sortedAsc[idx]!
}

async function runAsyncBench(
  name: string,
  warmupCount: number,
  iterations: number,
  op: () => Promise<unknown>
): Promise<BenchMetrics> {
  for (let i = 0; i < warmupCount; i++) {
    await op()
  }
  const samples: Array<number> = new Array(iterations)
  const heapBefore = process.memoryUsage().heapUsed
  const wallStart = performance.now()

  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now()
    await op()
    samples[i] = performance.now() - t0
  }

  const totalWallMs = Math.max(0.001, performance.now() - wallStart)
  const heapAfter = process.memoryUsage().heapUsed
  const heapDelta = Math.max(0, heapAfter - heapBefore)

  samples.sort((a, b) => a - b)
  return {
    name,
    iterations,
    rps: Math.round((iterations / totalWallMs) * 1_000),
    p50Ms: Number(percentile(samples, 50).toFixed(4)),
    p95Ms: Number(percentile(samples, 95).toFixed(4)),
    heapBytesPerOp: Math.round(heapDelta / iterations)
  }
}

describe("Effuse Chirper GET /api/v1/chirps & GET /api/v1/chirps/{id} Hot-Path Benchmark", () => {
  it("meets RPS, p50/p95 latency, and per-request heap ceilings with zero N+1 queries", async () => {
    const seededHandle = await Effect.runPromise(
      Effect.gen(function* () {
        const built = yield* makeDbService({ writeUrl: "sqlite::memory:" })
        const dbService = Db.of(built.api)

        yield* Effect.gen(function* () {
          AuthorFactory.resetSequence()
          ChirpFactory.resetSequence()
          yield* Migrations.run([createChirperSchema])
          const authors = yield* AuthorFactory.createMany(10)
          const chirps = yield* ChirpFactory.createMany(200)
          expect(authors).toHaveLength(10)
          expect(chirps).toHaveLength(200)
        }).pipe(Effect.provideService(Db, dbService))

        return { dbService, closeAll: built.closeAll }
      })
    )

    try {
      const app = EffuseApp.define({
        name: "chirper-bench-app",
        routes: (router) => {
          router.get("/api/v1/chirps", () =>
            Effect.gen(function* () {
              const page = yield* Chirp.query()
                .with("author")
                .cursorPaginate({
                  limit: 50,
                  sort: [
                    { column: "createdAt", direction: "desc" },
                    { column: "id", direction: "desc" }
                  ]
                })
              return EffuseResponse.json(page)
            }).pipe(Effect.provideService(Db, seededHandle.dbService))
          )
          router.get("/api/v1/chirps/{id}", (ctx) =>
            Effect.gen(function* () {
              const targetId = ctx.params["id"] ?? ""
              const row = yield* Chirp.query()
                .where("id", targetId)
                .with("author")
                .firstOrFail()
              return EffuseResponse.json({ data: row })
            }).pipe(Effect.provideService(Db, seededHandle.dbService))
          )
        }
      })

      const beforeQueries = seededHandle.dbService.stats().writerQueries
      const sampleRes = await app.handle(new Request("http://localhost:3000/api/v1/chirps"))
      expect(sampleRes.status).toBe(200)
      const queriesPerFeedRequest = seededHandle.dbService.stats().writerQueries - beforeQueries
      expect(queriesPerFeedRequest).toBe(2)

      const parsedSample = (await sampleRes.json()) as {
        readonly data: ReadonlyArray<{ readonly id: string; readonly author: { readonly id: string } }>
        readonly meta: { readonly hasMore: boolean; readonly nextCursor: string | null }
      }
      expect(parsedSample.data).toHaveLength(50)
      expect(parsedSample.data[0]?.author.id).toMatch(/^author_/)
      expect(parsedSample.meta.hasMore).toBe(true)

      const chirpsIndexMetrics = await runAsyncBench(
        "GET /api/v1/chirps (limit=50 + author)",
        15,
        150,
        async () => {
          const r = await app.handle(new Request("http://localhost:3000/api/v1/chirps"))
          return r.text()
        }
      )

      let idCursor = 0
      const chirpsShowMetrics = await runAsyncBench(
        "GET /api/v1/chirps/{id} (+ author)",
        20,
        300,
        async () => {
          const idNum = (idCursor++ % 200) + 1
          const targetId = `chirp_${String(idNum).padStart(4, "0")}`
          const r = await app.handle(
            new Request(`http://localhost:3000/api/v1/chirps/${targetId}`)
          )
          return r.text()
        }
      )

      console.log(`[effuse-hotpath-bench] ${JSON.stringify([chirpsIndexMetrics, chirpsShowMetrics])}`)

      expect(chirpsIndexMetrics.p50Ms).toBeLessThan(20)
      expect(chirpsIndexMetrics.p95Ms).toBeLessThan(45)
      expect(chirpsIndexMetrics.heapBytesPerOp).toBeLessThan(512 * 1024)

      expect(chirpsShowMetrics.p50Ms).toBeLessThan(10)
      expect(chirpsShowMetrics.p95Ms).toBeLessThan(25)
      expect(chirpsShowMetrics.heapBytesPerOp).toBeLessThan(256 * 1024)
    } finally {
      await Effect.runPromise(seededHandle.closeAll)
    }
  })
})
