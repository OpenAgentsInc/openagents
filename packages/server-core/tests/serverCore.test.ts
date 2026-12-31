import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import {
  Db,
  EffuseApp,
  EXPORTED_FIELDS,
  exportSafeSpan,
  Inflector,
  makeDbService,
  Migration,
  Migrations,
  Policy,
  Schedule,
  Storage,
  validateTrustedHostHeader
} from "../src/server/index.ts"
import { DbTestLayer, VirtualClock, VirtualClockLayer } from "../src/testing/index.ts"

describe("@openagentsinc/server-core boutique Effect 4.2.0 core", () => {
  it("runs forward-only SQLite migrations and parameterized queries via Db", async () => {
    const createItems = Migration.define({
      id: "0001_create_items",
      up: (schema) =>
        schema.createTable("items", (t) => {
          t.string("id", 36).primary()
          t.string("title", 120).notNull()
        })
    })

    const rows = await Effect.runPromise(
      Effect.gen(function* () {
        const built = yield* makeDbService({ writeUrl: "sqlite://:memory:" })
        try {
          const dbService = Db.of(built.api)
          return yield* Effect.gen(function* () {
            const applied = yield* Migrations.run([createItems])
            expect(applied.applied).toEqual(["0001_create_items"])
            const db = yield* Db
            yield* db.exec("INSERT INTO items (id, title) VALUES (?, ?)", ["it_1", "Hello"])
            return yield* db.query<{ readonly id: string; readonly title: string }>(
              "SELECT id, title FROM items WHERE id = ?",
              ["it_1"]
            )
          }).pipe(Effect.provideService(Db, dbService))
        } finally {
          yield* built.closeAll
        }
      })
    )

    expect(rows).toEqual([{ id: "it_1", title: "Hello" }])
  })

  it("provides lean Inflector, Policy, Storage, Schedule, VirtualClock, and 34-field Telemetry", async () => {
    expect(Inflector.snakeCase("accountId")).toBe("account_id")
    expect(Inflector.camelCase("account_id")).toBe("accountId")
    expect(EXPORTED_FIELDS.length).toBe(34)
    expect(validateTrustedHostHeader("openagents.com", ["openagents.com", "*.openagents.com"])).toBe(true)
    expect(validateTrustedHostHeader("evil.example", ["openagents.com"])).toBe(false)

    const safeSpan = exportSafeSpan({
      name: "http.server.request",
      startTimeMs: 1000,
      endTimeMs: 1012,
      status: "ok",
      attributes: {
        method: "GET",
        path: "/api/items?token=secret_123",
        email: "user@example.com"
      }
    })
    expect((safeSpan.attributes as Record<string, unknown>)["email"]).toBeUndefined()
    expect(String(safeSpan.attributes["path"])).not.toContain("secret_123")

    const ItemPolicy = Policy.define<{ readonly id: string }, { readonly ownerId: string }>("Item", {
      edit: (actor: { readonly id: string }, item: { readonly ownerId: string }) =>
        actor.id === item.ownerId
    })
    expect(await Effect.runPromise(Policy.allows({ id: "u1" }, ItemPolicy, "edit", { ownerId: "u1" }))).toBe(true)
    expect(await Effect.runPromise(Policy.allows({ id: "u2" }, ItemPolicy, "edit", { ownerId: "u1" }))).toBe(false)

    let ran = 0
    const sched = Schedule.define((cron) => {
      cron.effect("tick", () => Effect.sync(() => { ran += 1 })).everyMinute()
    })

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const storage = yield* Storage
          const disk = storage.disk()
          yield* disk.putBytes("hello.txt", new TextEncoder().encode("world"))
          const raw = yield* disk.getBytes("hello.txt")
          expect(new TextDecoder().decode(raw)).toBe("world")

          yield* VirtualClock.travel("1 minute")
          const outcomes = yield* sched.runDue()
          expect(outcomes).toHaveLength(1)
          expect(ran).toBe(1)
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              Storage.memoryDiskLayer(),
              VirtualClockLayer("2026-12-25T00:00:00.000Z"),
              DbTestLayer()
            )
          )
        )
      )
    )
  })

  it("handles HTTP routes cleanly through EffuseApp / ServerApp", async () => {
    const app = EffuseApp.define({
      name: "server-core-smoke",
      routes: (router) => {
        router.health("/up")
        router.get("/ping", (ctx) => ctx.json({ ok: true, mode: "boutique-effect" }))
      }
    })

    const res = await app.handle(new Request("http://localhost:3000/ping"))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, mode: "boutique-effect" })
  })
})
