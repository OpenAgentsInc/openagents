/**
 * `CoalesceApp` (over `@openagentsinc/server-core/server`) + `psionic://shm/` `CSHM` + Tier-3 GPU Slab Hot-Path Benchmark.
 *
 * Seeds 10 authors & 200 chirps (`Chirper` schema), benchmarks:
 *   1. `GET /api/v1/chirps` (paginated 50 with eager-loaded `author` via 2 SQL queries)
 *   2. `GET /api/v1/chirps/{id}` (single chirp with eager-loaded `author`)
 *   3. `psionic://shm/` `CSHM` binary slot write/read (`768`-dim `Float32Array`, `0` base64 bytes)
 *   4. Tier-3 GPU Zeratul slab frame encoding (`encodeZeratulSlabHeader` + instance/glyph slab)
 * and asserts p50/p95 latency and per-request heap allocation ceilings.
 */
import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import {
  CSHM_DTYPE_F32,
  CSHM_FLAG_PAYLOAD_CRC,
  CoalesceBinaryPort,
  createCoalesceTearSimulator,
  decodeCoalesceShmFrame,
  encodeCoalesceShmFrame,
  encodeZeratulSlabHeader,
  viewSlotAsFloat32Array
} from "../src/index.js"
import {
  CoalesceApp,
  CoalesceResponse,
  Db,
  makeDbService,
  Migration,
  Migrations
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

interface AuthorRow {
  readonly id: string
  readonly name: string
  readonly handle: string
  readonly bio: string
  readonly created_at: string
  readonly updated_at: string
}

interface ChirpRow {
  readonly id: string
  readonly author_id: string
  readonly message: string
  readonly likes_count: number
  readonly created_at: string
  readonly updated_at: string
}

const queryChirpsPageWithAuthors = (limit: number) =>
  Effect.gen(function* () {
    const db = yield* Db
    const rows = yield* db.query<ChirpRow>(
      "SELECT id, author_id, message, likes_count, created_at, updated_at FROM chirps ORDER BY created_at DESC, id DESC LIMIT ?",
      [limit + 1]
    )
    const hasMore = rows.length > limit
    const pageRows = hasMore ? rows.slice(0, limit) : rows
    const authorIds = [...new Set(pageRows.map((r) => r.author_id))]
    const authorRows =
      authorIds.length > 0
        ? yield* db.query<AuthorRow>(
            `SELECT id, name, handle, bio, created_at, updated_at FROM authors WHERE id IN (${authorIds.map(() => "?").join(", ")})`,
            authorIds
          )
        : []
    const authorById = new Map(authorRows.map((a) => [a.id, a]))
    const data = pageRows.map((r) => ({
      id: r.id,
      authorId: r.author_id,
      message: r.message,
      likesCount: r.likes_count,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      author: authorById.get(r.author_id)!
    }))
    return {
      data,
      meta: {
        hasMore,
        nextCursor: hasMore ? pageRows[pageRows.length - 1]?.id ?? null : null
      }
    }
  })

const querySingleChirpWithAuthor = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db
    const rows = yield* db.query<ChirpRow>(
      "SELECT id, author_id, message, likes_count, created_at, updated_at FROM chirps WHERE id = ? LIMIT 1",
      [id]
    )
    const chirp = rows[0]
    if (!chirp) return null
    const authors = yield* db.query<AuthorRow>(
      "SELECT id, name, handle, bio, created_at, updated_at FROM authors WHERE id = ? LIMIT 1",
      [chirp.author_id]
    )
    return {
      id: chirp.id,
      authorId: chirp.author_id,
      message: chirp.message,
      likesCount: chirp.likes_count,
      createdAt: chirp.created_at,
      updatedAt: chirp.updated_at,
      author: authors[0]!
    }
  })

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

function runSyncBench(
  name: string,
  warmupCount: number,
  iterations: number,
  op: () => unknown
): BenchMetrics {
  for (let i = 0; i < warmupCount; i++) {
    op()
  }
  const samples: Array<number> = new Array(iterations)
  const heapBefore = process.memoryUsage().heapUsed
  const wallStart = performance.now()

  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now()
    op()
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

describe("CoalesceApp over Effuse + psionic://shm CSHM + Tier-3 GPU Slab Hot-Path Benchmark", () => {
  it("meets p50/p95 latency and per-request heap ceilings across all 4 hot paths", async () => {
    const seededHandle = await Effect.runPromise(
      Effect.gen(function* () {
        const built = yield* makeDbService({ writeUrl: "sqlite::memory:" })
        const dbService = Db.of(built.api)

        yield* Effect.gen(function* () {
          yield* Migrations.run([createChirperSchema])
          const db = yield* Db
          const baseTs = new Date(1_798_156_800_000).toISOString()
          for (let seq = 1; seq <= 10; seq++) {
            yield* db.exec(
              "INSERT INTO authors (id, name, handle, bio, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
              [
                `author_${String(seq).padStart(3, "0")}`,
                `Author ${seq}`,
                `chirper_${seq}_a${seq}`,
                `Deterministic benchmark author ${seq}`,
                baseTs,
                baseTs
              ]
            )
          }
          for (let seq = 1; seq <= 200; seq++) {
            const ts = new Date(1_798_156_800_000 + seq * 1_000).toISOString()
            yield* db.exec(
              "INSERT INTO chirps (id, author_id, message, likes_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
              [
                `chirp_${String(seq).padStart(4, "0")}`,
                `author_${String(((seq - 1) % 10) + 1).padStart(3, "0")}`,
                `Benchmark chirp message ${seq}`,
                seq % 250,
                ts,
                ts
              ]
            )
          }
        }).pipe(Effect.provideService(Db, dbService))

        return { dbService, closeAll: built.closeAll }
      })
    )

    try {
      const benchApp = CoalesceApp.define({
        name: "coalesce-bench",
        routes: (router) => {
          router.get("/api/v1/chirps", () =>
            Effect.gen(function* () {
              const page = yield* queryChirpsPageWithAuthors(50)
              return CoalesceResponse.json(page)
            })
          )
        }
      }).withLayer(Layer.succeed(Db, seededHandle.dbService))

      // Verify `GET /api/v1/chirps` via CoalesceApp executes exactly 2 SQL queries (zero N+1!)
      const beforeQueries = seededHandle.dbService.stats().writerQueries
      const httpResp = await benchApp.handle(new Request("http://localhost:3000/api/v1/chirps"))
      expect(httpResp.status).toBe(200)
      const sampleFeedJson = await httpResp.text()
      const queriesPerFeedRequest = seededHandle.dbService.stats().writerQueries - beforeQueries
      expect(queriesPerFeedRequest).toBe(2)

      const parsedSample = JSON.parse(sampleFeedJson) as {
        readonly data: ReadonlyArray<{ readonly id: string; readonly author: { readonly id: string } }>
        readonly meta: { readonly hasMore: boolean; readonly nextCursor: string | null }
      }
      expect(parsedSample.data).toHaveLength(50)
      expect(parsedSample.data[0]?.author.id).toMatch(/^author_/)
      expect(parsedSample.meta.hasMore).toBe(true)

      // 1. Benchmark GET /api/v1/chirps (paginated 50 + eager-loaded author)
      const chirpsIndexMetrics = await runAsyncBench("GET /api/v1/chirps (limit=50 + author)", 15, 150, () =>
        Effect.runPromise(
          Effect.gen(function* () {
            const page = yield* queryChirpsPageWithAuthors(50)
            return JSON.stringify(page)
          }).pipe(Effect.provideService(Db, seededHandle.dbService))
        )
      )

      // 2. Benchmark GET /api/v1/chirps/{id} (single chirp + eager-loaded author)
      let idCursor = 0
      const chirpsShowMetrics = await runAsyncBench("GET /api/v1/chirps/{id} (+ author)", 20, 300, () => {
        const idNum = (idCursor++ % 200) + 1
        const targetId = `chirp_${String(idNum).padStart(4, "0")}`
        return Effect.runPromise(
          Effect.gen(function* () {
            const row = yield* querySingleChirpWithAuthor(targetId)
            return JSON.stringify({ data: row })
          }).pipe(Effect.provideService(Db, seededHandle.dbService))
        )
      })

      // 3. Benchmark `psionic://shm/` CSHM binary slot write/read (768-dim f32 vector = 3,072 B, 0 base64!)
      const sim = createCoalesceTearSimulator({ maxSlots: 8, gpuBackend: "metal" })
      const embeddingVec = new Float32Array(768)
      for (let i = 0; i < embeddingVec.length; i++) {
        embeddingVec[i] = Math.fround((i % 32) * 0.03125)
      }

      const framedSample = encodeCoalesceShmFrame({
        dtype: CSHM_DTYPE_F32,
        flags: CSHM_FLAG_PAYLOAD_CRC,
        generation: 1n,
        payload: new Uint8Array(
          embeddingVec.buffer,
          embeddingVec.byteOffset,
          embeddingVec.byteLength
        ),
        dim0: 768,
        dim1: 1
      })
      expect(framedSample.byteLength).toBe(32 + 768 * 4)
      const decodedSample = decodeCoalesceShmFrame(framedSample)
      expect(decodedSample?.header.byteLength).toBe(3072)

      const shmPortMetrics = await runAsyncBench("psionic://shm CSHM 768-f32 slot write+read", 25, 400, () =>
        Effect.runPromise(
          Effect.gen(function* () {
            const port = yield* CoalesceBinaryPort
            const written = yield* port.writeSlot({
              slotId: "psionic.embed.768",
              dtype: CSHM_DTYPE_F32,
              flags: CSHM_FLAG_PAYLOAD_CRC,
              dim0: 768,
              dim1: 1,
              payload: embeddingVec
            })
            const snap = yield* port.readSlot("psionic.embed.768", written.generation)
            return viewSlotAsFloat32Array(snap)[0]
          }).pipe(Effect.provide(sim.layer))
        )
      )

      // 4. Benchmark Tier-3 GPU Zeratul Slab Frame Encoding (64-byte header + 64 GPU instances * 32B)
      const instanceSlabPayload = new Uint8Array(64 * 32)
      let frameSeq = 0
      const gpuSlabMetrics = runSyncBench("Tier-3 GPU Zeratul SLAB frame encode", 50, 2_000, () => {
        frameSeq += 1
        const hdr = encodeZeratulSlabHeader({
          viewportW: 393,
          viewportH: 852,
          composerY: 780,
          composerH: 52,
          instanceCount: 64,
          glyphCount: 512,
          a11yCount: 12,
          hasInputAirlock: true,
          isStatic: false,
          frameSeq
        })
        const frame = new Uint8Array(hdr.byteLength + instanceSlabPayload.byteLength)
        frame.set(hdr, 0)
        frame.set(instanceSlabPayload, hdr.byteLength)
        return frame.byteLength
      })

      const summary = [
        chirpsIndexMetrics,
        chirpsShowMetrics,
        shmPortMetrics,
        gpuSlabMetrics
      ]
      console.log(`[coalesce-hotpath-bench] ${JSON.stringify(summary)}`)

      expect(chirpsIndexMetrics.p50Ms).toBeLessThan(15)
      expect(chirpsIndexMetrics.p95Ms).toBeLessThan(35)
      expect(chirpsIndexMetrics.heapBytesPerOp).toBeLessThan(512 * 1024)

      expect(chirpsShowMetrics.p50Ms).toBeLessThan(5)
      expect(chirpsShowMetrics.p95Ms).toBeLessThan(15)
      expect(chirpsShowMetrics.heapBytesPerOp).toBeLessThan(128 * 1024)

      expect(shmPortMetrics.p50Ms).toBeLessThan(3)
      expect(shmPortMetrics.p95Ms).toBeLessThan(10)
      expect(shmPortMetrics.heapBytesPerOp).toBeLessThan(64 * 1024)

      expect(gpuSlabMetrics.p50Ms).toBeLessThan(0.5)
      expect(gpuSlabMetrics.p95Ms).toBeLessThan(2)
      expect(gpuSlabMetrics.heapBytesPerOp).toBeLessThan(16 * 1024)
    } finally {
      await Effect.runPromise(seededHandle.closeAll)
    }
  })
})
