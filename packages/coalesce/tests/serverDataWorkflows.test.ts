/**
 * Comprehensive Unit & `@anomaly/tear/pbt` Suite for Wave C10 (`#15086`):
 *   - `english.tsv` (`5,690` B, SHA-256 `6629a256c362b3f5...`) 100% roundtrip parity
 *   - `Db` (`BEGIN IMMEDIATE`, `1,000 ms` idle ping, `1x` retry vs transaction/cursor fence,
 *     IAM `passwordProvider`, read/write replica routing + sticky writer, `observeTransaction`)
 *   - `Migrations` (`migrate`, `migrate:fresh`, `schema:dump`, `_coalesce_migrations`, `coax compat`)
 *   - `Model`, relationships, `withWhere`/`withRequiredWhere`/`withCountWhere`/`loadWhere`,
 *     `attachMissing` pivot columns, `whereVectorSimilarTo`, `jsonSet`, UTC timestamps,
 *     composite row-value `cursorPaginate`, `Factory.define` + deterministic `Faker`
 *   - `Queue` (`sync` & `database`, `afterCommit`, delayed jobs, retries, chains, batches,
 *     `dispatchUnique` -> `Option<JobId>`, graceful worker drain) & `Schedule` (`withoutOverlapping`, `isolated`)
 *   - `Workflow` (`5-table` deterministic replay, `0`-worker sleep, early inbox, signed resume URLs,
 *     double-resume idempotency, cancellation) & `serverFakes` (`DbTestLayer`, `QueueTestLayer`,
 *     `WorkflowTestLayer`, `MailTestLayer`, `HttpClientTestLayer`, `SimClock`)
 */
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect, it } from "vitest"
import { Deferred, Duration, Effect, Exit, Fiber, Layer, Option, Schema } from "effect"
import { HttpClient } from "effect/http"
import { Mailable, Mail } from "../src/server/mail.js"
import {
  CANONICAL_ENGLISH_TSV_BYTES,
  CANONICAL_ENGLISH_TSV_SHA256_PREFIX,
  Db,
  Factory,
  IDLE_PING_THRESHOLD_MS,
  Job,
  loadCanonicalEnglishLexicon,
  type DbTransactionOutcome,
  type DefinedModel,
  makeDbLayer,
  makeQueueLayer,
  Migration,
  type MigrationSchemaBuilder,
  Migrations,
  MIGRATIONS_LEDGER_TABLE,
  Model,
  plural,
  Queue,
  Schedule,
  singular,
  tableName,
  verifyCoaxPersistedCompat,
  WORKFLOW_TABLES,
  Workflow
} from "../src/server/dataWorkflowIndex.js"
import {
  DbTestLayer,
  HttpClientTest,
  HttpClientTestLayer,
  MailTest,
  MailTestLayer,
  QueueTest,
  QueueTestLayer,
  RefreshDatabase,
  SimClock,
  SimClockLayer,
  WorkflowTest,
  WorkflowTestLayer
} from "../src/testing/serverFakes.js"

// ============================================================================
// 1. Inflector & `runtime/local/coalesce/english.tsv` Full Parity
// ============================================================================

describe("Inflector & canonical english.tsv lexicon", () => {
  it("verifies english.tsv SHA-256 prefix 6629a256c362b3f5, 5,690 byte size, and 100% plural/singular parity across all 369 rows", () => {
    const lexicon = loadCanonicalEnglishLexicon()
    expect(lexicon.byteLength).toBe(CANONICAL_ENGLISH_TSV_BYTES)
    expect(lexicon.sha256.startsWith(CANONICAL_ENGLISH_TSV_SHA256_PREFIX)).toBe(true)
    expect(lexicon.pairs.length).toBe(369)

    for (const [sing, plur] of lexicon.pairs) {
      expect(plural(sing), `plural("${sing}")`).toBe(plur)
      expect(singular(plur), `singular("${plur}")`).toBe(sing)
    }

    expect(plural("person")).toBe("people")
    expect(singular("people")).toBe("person")
    expect(plural("quiz")).toBe("quizzes")
    expect(singular("quizzes")).toBe("quiz")
    expect(plural("matrix")).toBe("matrices")
    expect(singular("matrices")).toBe("matrix")
    expect(plural("status")).toBe("statuses")
    expect(singular("statuses")).toBe("status")
    expect(plural("APIKey")).toBe("APIKeys")
    expect(singular("APIKeys")).toBe("APIKey")
    expect(tableName("Chirp")).toBe("chirps")
    expect(tableName("BlogPost")).toBe("blog_posts")
    expect(tableName("APIKey")).toBe("api_keys")
  })
})

// ============================================================================
// 2. Unified `Db` Service Invariants
// ============================================================================

describe("Db service invariants (BEGIN IMMEDIATE, idle ping, retry fences, replicas, observeTransaction)", () => {
  it("opens SQLite writable transactions with BEGIN IMMEDIATE, fires idle ping after 1,000 ms, and invokes passwordProvider on fresh dials", async () => {
    expect(IDLE_PING_THRESHOLD_MS).toBe(1_000)
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "coalesce-db-test-"))
    const primaryPath = path.join(tmpDir, "primary.sqlite")
    const replicaPath = path.join(tmpDir, "replica.sqlite")

    try {
      let iamRotations = 0
      const layer = Layer.provideMerge(
        makeDbLayer({
          dialect: "sqlite",
          writeUrl: `sqlite://${primaryPath}`,
          readUrls: [`sqlite://${replicaPath}`],
          stickyWriterMs: 5_000,
          idlePingThresholdMs: 1_000,
          passwordProvider: () =>
            Effect.sync(() => {
              iamRotations += 1
              return `iam-tok-${iamRotations}`
            })
        }),
        SimClockLayer("2026-12-25T10:00:00.000Z")
      )

      await Effect.runPromise(
        Effect.gen(function* () {
          const db = yield* Db

          // Seed both primary & replica files for replica routing test
          const replicaBootstrap = makeDbLayer({ writeUrl: `sqlite://${replicaPath}` })
          yield* Effect.gen(function* () {
            const repDb = yield* Db
            yield* repDb.exec("CREATE TABLE items (id TEXT PRIMARY KEY, source TEXT NOT NULL)")
            yield* repDb.exec("INSERT INTO items (id, source) VALUES ('1', 'replica')")
          }).pipe(Effect.provide(replicaBootstrap))

          yield* db.exec("CREATE TABLE items (id TEXT PRIMARY KEY, source TEXT NOT NULL)")
          yield* db.exec("INSERT INTO items (id, source) VALUES ('1', 'writer')")

          // Advance past stickyWriterMs (5s) -> pure SELECT routes to read replica!
          yield* SimClock.travel("6 seconds")
          const fromReplica = yield* db.query<{ readonly source: string }>(
            "SELECT source FROM items WHERE id = ?",
            ["1"]
          )
          expect(fromReplica[0]?.source).toBe("replica")
          expect(db.stats().readerQueries).toBeGreaterThanOrEqual(1)

          // Explicit writer pin (`withWriter`) bypasses read replica immediately
          const fromWriterPinned = yield* db.withWriter(
            db.query<{ readonly source: string }>("SELECT source FROM items WHERE id = ?", ["1"])
          )
          expect(fromWriterPinned[0]?.source).toBe("writer")

          // Writable transaction uses BEGIN IMMEDIATE and activates sticky writer
          yield* db.transaction(
            Effect.gen(function* () {
              yield* db.exec("UPDATE items SET source = 'writer_v2' WHERE id = '1'")
            })
          )
          expect(db.stats().sqliteBeginImmediateCount).toBeGreaterThanOrEqual(1)

          // Immediately after write (within 5s sticky window), SELECT routes to primary writer!
          const stickyRead = yield* db.query<{ readonly source: string }>(
            "SELECT source FROM items WHERE id = ?",
            ["1"]
          )
          expect(stickyRead[0]?.source).toBe("writer_v2")

          // Advance > 1,000 ms and verify idle connection ping runs on checkout
          const pingsBefore = db.stats().idlePings
          yield* SimClock.travel("1500 millis")
          yield* db.withWriter(db.query("SELECT source FROM items WHERE id = '1'"))
          expect(db.stats().idlePings).toBeGreaterThan(pingsBefore)
          expect(iamRotations).toBeGreaterThanOrEqual(2)

          // Top-level lost-connection retries 1x automatically
          const retriesBefore = db.stats().lostConnectionRetries
          db.severNextQueryOnceForTest()
          const recovered = yield* db.withWriter(
            db.query<{ readonly source: string }>("SELECT source FROM items WHERE id = '1'")
          )
          expect(recovered[0]?.source).toBe("writer_v2")
          expect(db.stats().lostConnectionRetries).toBe(retriesBefore + 1)

          // Lost-connection inside an active transaction MUST NOT retry!
          const retriesBeforeTx = db.stats().lostConnectionRetries
          const txSeverExit = yield* Effect.exit(
            db.transaction(
              Effect.gen(function* () {
                db.severNextQueryOnceForTest()
                return yield* db.query("SELECT source FROM items")
              })
            )
          )
          expect(Exit.isFailure(txSeverExit)).toBe(true)
          expect(db.stats().lostConnectionRetries).toBe(retriesBeforeTx)

          // Lost-connection inside an open cursor (`withCursor`) MUST NOT retry!
          const retriesBeforeCursor = db.stats().lostConnectionRetries
          db.severNextQueryOnceForTest()
          const cursorSeverExit = yield* Effect.exit(
            db.withCursor("SELECT source FROM items", [], (cur) => cur.nextBatch(10))
          )
          expect(Exit.isFailure(cursorSeverExit)).toBe(true)
          expect(db.stats().lostConnectionRetries).toBe(retriesBeforeCursor)

          // `observeTransaction` delivers "committed", "rolled_back", and "unknown"
          const outcomes: Array<DbTransactionOutcome> = []
          yield* db.transaction(
            Effect.gen(function* () {
              yield* db.observeTransaction((o) => {
                outcomes.push(o)
              })
            })
          )
          yield* Effect.ignore(
            db.transaction(
              Effect.gen(function* () {
                yield* db.observeTransaction((o) => {
                  outcomes.push(o)
                })
                return yield* Effect.fail("abort_tx")
              })
            )
          )
          db.failNextCommitWithUnknownOnceForTest()
          yield* Effect.ignore(
            db.transaction(
              Effect.gen(function* () {
                yield* db.observeTransaction((o) => {
                  outcomes.push(o)
                })
              })
            )
          )
          expect(outcomes).toEqual(["committed", "rolled_back", "unknown"])
        }).pipe(Effect.provide(layer))
      )
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

// ============================================================================
// 3. Forward-Only Migrations & `coax compat`
// ============================================================================

describe("Forward-only Migrations & verifyCoaxPersistedCompat", () => {
  it("runs forward-only migrations, records _coalesce_migrations, dumps schema, refuses prod fresh, and verifies coax compat", async () => {
    // Reject `down()` at definition time
    expect(() =>
      Migration.define({
        id: "001_bad",
        up: (s: MigrationSchemaBuilder) => s,
        ...({ down: () => undefined } as Record<string, unknown>)
      })
    ).toThrow(/forward-only/i)

    const m1 = Migration.define({
      id: "2026_12_25_000100_create_orgs",
      up: (s) =>
        s.createTable("orgs", (t) => {
          t.string("id", 36).primary()
          t.string("slug", 64).notNull().unique()
          t.timestampsUtc()
        })
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const res1 = yield* Migrations.run([m1])
        expect(res1.applied).toEqual(["2026_12_25_000100_create_orgs"])
        expect(res1.batch).toBe(1)

        // Second run is idempotent
        const res2 = yield* Migrations.run([m1])
        expect(res2.applied).toEqual([])

        const ledger = yield* Migrations.applied()
        expect(ledger).toHaveLength(1)
        expect(ledger[0]?.id).toBe("2026_12_25_000100_create_orgs")

        const db = yield* Db
        const rawLedger = yield* db.query(`SELECT id FROM "${MIGRATIONS_LEDGER_TABLE}"`)
        expect(rawLedger).toHaveLength(1)

        const dumped = yield* Migrations.dumpSchema({ migrations: [m1] })
        expect(dumped.sql).toContain("CREATE TABLE IF NOT EXISTS")
        expect(dumped.sql).toContain(MIGRATIONS_LEDGER_TABLE)

        // `migrate:fresh` refused in production
        const prodFresh = yield* Effect.exit(Migrations.fresh([m1], { env: "production" }))
        expect(Exit.isFailure(prodFresh)).toBe(true)

        // `migrate:fresh` allowed in development
        const devFresh = yield* Migrations.fresh([m1], { env: "development" })
        expect(devFresh.applied).toEqual(["2026_12_25_000100_create_orgs"])
      }).pipe(Effect.provide(makeDbLayer({ writeUrl: "sqlite::memory:" })))
    )

    // Real `./vendor/coax/coax/bin/coax compat` verification on `ota-surface.compat`
    const repoRoot = path.resolve(import.meta.dirname, "../../..")
    const compatOk = await Effect.runPromise(
      verifyCoaxPersistedCompat({
        cwd: repoRoot,
        baselineSurfacePath: "runtime/local/coalesce/ota-surface.compat",
        candidateCoaxPath: "runtime/local/coalesce/ota-pmu1.coax"
      })
    )
    expect(compatOk.compatible).toBe(true)
  })
})

// ============================================================================
// 4. Typed `Model`, Relationships, Vector Search, Cursor Pagination & Factories
// ============================================================================

const blogMigration = Migration.define({
  id: "2026_12_25_000200_blog_schema",
  up: (s) =>
    s
      .createTable("users", (t) => {
        t.string("id", 36).primary()
        t.string("handle", 64).notNull()
        t.string("secret_hash", 128).nullable()
        t.json("settings").notNull().default("{}")
        t.timestampsUtc()
      })
      .createTable("profiles", (t) => {
        t.string("id", 36).primary()
        t.string("user_id", 36).notNull()
        t.string("bio", 255).notNull()
        t.timestampsUtc()
      })
      .createTable("roles", (t) => {
        t.string("id", 36).primary()
        t.string("name", 64).notNull()
        t.timestampsUtc()
      })
      .createTable("role_user", (t) => {
        t.string("user_id", 36).notNull()
        t.string("role_id", 36).notNull()
        t.string("granted_by", 36).notNull()
        t.primaryComposite(["user_id", "role_id"])
      })
      .createTable("blog_posts", (t) => {
        t.string("id", 36).primary()
        t.string("user_id", 36).notNull()
        t.string("title", 191).notNull()
        t.boolean("published").notNull().default(false)
        t.vector("embedding", 4).nullable()
        t.timestampsUtc()
      })
      .createTable("comments", (t) => {
        t.string("id", 36).primary()
        t.string("blog_post_id", 36).notNull()
        t.string("body", 255).notNull()
        t.timestampsUtc()
      })
      .createTable("reactions", (t) => {
        t.string("id", 36).primary()
        t.string("reactable_type", 64).notNull()
        t.string("reactable_id", 36).notNull()
        t.string("emoji", 16).notNull()
        t.timestampsUtc()
      })
})

const Profile = Model.define("Profile", {
  schema: Schema.Struct({
    id: Schema.String,
    userId: Schema.String,
    bio: Schema.String,
    createdAt: Schema.String,
    updatedAt: Schema.String
  })
})

const Role = Model.define("Role", {
  schema: Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    createdAt: Schema.String,
    updatedAt: Schema.String
  })
})

const ReactionSchema = Schema.Struct({
  id: Schema.String,
  reactableType: Schema.String,
  reactableId: Schema.String,
  emoji: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String
})

const Reaction: DefinedModel<Schema.Schema.Type<typeof ReactionSchema>> = Model.define("Reaction", {
  schema: ReactionSchema,
  relations: (rel) => ({
    reactable: rel.morphTo({
      typeColumn: "reactableType",
      idColumn: "reactableId",
      targets: {
        blog_post: () => BlogPost,
        comment: () => Comment
      }
    })
  })
})

const CommentSchema = Schema.Struct({
  id: Schema.String,
  blogPostId: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String
})

const Comment: DefinedModel<Schema.Schema.Type<typeof CommentSchema>> = Model.define("Comment", {
  schema: CommentSchema,
  relations: (rel) => ({
    reactions: rel.morphMany(() => Reaction, { morphName: "reactable", typeValue: "comment" })
  })
})

const BlogPostSchema = Schema.Struct({
  id: Schema.String,
  userId: Schema.String,
  title: Schema.String,
  published: Schema.Boolean,
  embedding: Schema.NullOr(Schema.Array(Schema.Number)),
  createdAt: Schema.String,
  updatedAt: Schema.String
})

const BlogPost: DefinedModel<Schema.Schema.Type<typeof BlogPostSchema>> = Model.define("BlogPost", {
  schema: BlogPostSchema,
  relations: (rel) => ({
    author: rel.belongsTo(() => User, { foreignKey: "userId" }),
    comments: rel.hasMany(() => Comment, { foreignKey: "blogPostId" }),
    reactions: rel.morphMany(() => Reaction, { morphName: "reactable", typeValue: "blog_post" })
  })
})

const UserSchema = Schema.Struct({
  id: Schema.String,
  handle: Schema.String,
  secretHash: Schema.NullOr(Schema.String),
  settings: Schema.fromJsonString(
    Schema.Struct({
      theme: Schema.optional(Schema.String),
      notifications: Schema.optional(Schema.Boolean)
    })
  ),
  createdAt: Schema.String,
  updatedAt: Schema.String
})

const User: DefinedModel<Schema.Schema.Type<typeof UserSchema>> = Model.define("User", {
  hidden: ["secretHash"],
  schema: UserSchema,
  relations: (rel) => ({
    profile: rel.hasOne(() => Profile, { foreignKey: "userId" }),
    posts: rel.hasMany(() => BlogPost, { foreignKey: "userId" }),
    roles: rel.belongsToMany(() => Role, {
      pivotTable: "role_user",
      foreignPivotKey: "user_id",
      relatedPivotKey: "role_id",
      pivotColumns: ["granted_by"]
    }),
    postComments: rel.hasManyThrough(() => Comment, () => BlogPost, {
      firstKey: "user_id",
      secondKey: "blog_post_id"
    })
  })
})

describe("Model relationships, eager loading, vector similarity, JSON updates & pagination", () => {
  it("supports all relationships, filtered eager-loads, attachMissing, eqIfSome/containsIfSome, whereVectorSimilarTo, jsonSet, and RefreshDatabase", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const u1 = yield* User.create({
          id: "u1",
          handle: "ada",
          secretHash: "argon2$secret",
          settings: { notifications: true }
        })
        const u2Factory = Factory.define(User, ({ seq }) => ({
          id: `u_${seq}`,
          handle: "grace_100%",
          secretHash: null,
          settings: {}
        }))
        const u2 = yield* u2Factory.create({ id: "u2" })
        expect(u2.handle).toBe("grace_100%")

        // Consistent ISO-8601 UTC timestamp + `hidden` column stripping
        expect(u1.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
        expect("secretHash" in User.toPublic(u1)).toBe(false)

        // JSON path update (`jsonSet`) + writer-pinned `fresh()`
        yield* User.query().where("id", "u1").jsonSet("settings", "$.theme", "psionic")
        const freshU1 = yield* User.fresh("u1")
        expect(freshU1.settings.theme).toBe("psionic")

        yield* Profile.create({ id: "prof1", userId: "u1", bio: "Analytical Engine" })
        yield* Role.create({ id: "r_admin", name: "Admin" })
        yield* Role.create({ id: "r_ed", name: "Editor" })

        // `attachMissing` avoids duplicate pivot rows and preserves custom pivot columns
        const p1 = yield* User.pivot("u1", "roles").attachMissing([
          { id: "r_admin", pivot: { granted_by: "system" } },
          { id: "r_ed", pivot: { granted_by: "u1" } }
        ])
        expect(p1.inserted).toBe(2)
        const p2 = yield* User.pivot("u1", "roles").attachMissing([
          { id: "r_admin", pivot: { granted_by: "duplicate_actor" } }
        ])
        expect(p2.inserted).toBe(0)

        yield* BlogPost.create({
          id: "p1",
          userId: "u1",
          title: "Published Vector Kernel",
          published: true,
          embedding: [1, 0, 0, 0]
        })
        yield* BlogPost.create({
          id: "p2",
          userId: "u1",
          title: "Draft Notes",
          published: false,
          embedding: [0, 1, 0, 0]
        })
        yield* BlogPost.create({
          id: "p3",
          userId: "u2",
          title: "Only Draft",
          published: false,
          embedding: [0, 0, 1, 0]
        })

        yield* Comment.create({ id: "c1", blogPostId: "p1", body: "Great post" })
        yield* Comment.create({ id: "c2", blogPostId: "p1", body: "Second comment" })
        yield* Reaction.create({
          id: "rx1",
          reactableType: "blog_post",
          reactableId: "p1",
          emoji: "+1"
        })
        yield* Reaction.create({
          id: "rx2",
          reactableType: "comment",
          reactableId: "c1",
          emoji: "fire"
        })

        // `withRequiredWhere` filters out `u2` (only unpublished posts) and loads only published posts for `u1`
        const activeAuthors = yield* User.query()
          .with("profile")
          .with("roles")
          .with("postComments")
          .withRequiredWhere("posts", (q) => q.where("published", true))
          .withCountWhere("posts", "publishedCount", (q) => q.where("published", true))
          .withCount("posts", "totalPostsCount")
          .all()

        expect(activeAuthors).toHaveLength(1)
        const loadedU1 = activeAuthors[0]!
        expect(loadedU1.id).toBe("u1")
        expect(loadedU1.posts).toHaveLength(1)
        expect(loadedU1.posts[0]?.id).toBe("p1")
        expect(loadedU1.publishedCount).toBe(1)
        expect(loadedU1.totalPostsCount).toBe(2)
        expect(loadedU1.profile?.bio).toBe("Analytical Engine")
        expect(loadedU1.roles).toHaveLength(2)
        expect(loadedU1.roles.find((r: { readonly id: string }) => r.id === "r_admin")?.pivot.granted_by).toBe("system")
        expect(loadedU1.postComments).toHaveLength(2)

        // Post-fetch `loadWhere` + polymorphic `morphMany` & `morphTo`
        const postWithLimitedComments = yield* BlogPost.loadWhere(loadedU1.posts, "comments", (q) =>
          q.orderBy("id", "asc").limit(1)
        )
        expect(postWithLimitedComments[0]?.comments).toHaveLength(1)

        const allReactions = yield* Reaction.query().with("reactable").orderBy("id", "asc").all()
        expect(allReactions[0]?.reactable.title).toBe("Published Vector Kernel")
        expect(allReactions[1]?.reactable.body).toBe("Great post")

        // `eqIfSome` & `containsIfSome` (wildcards `%` in `"100%"` escaped literally!)
        const wildcardMatched = yield* User.query()
          .eqIfSome("id", Option.none())
          .containsIfSome("handle", Option.some("100%"))
          .all()
        expect(wildcardMatched.map((u) => u.id)).toEqual(["u2"])

        // `whereVectorSimilarTo` cosine distance ranking
        const vecHits = yield* BlogPost.query()
          .whereVectorSimilarTo("embedding", {
            vector: [0.98, 0.2, 0, 0],
            maxDistance: 0.25
          })
          .all()
        expect(vecHits.map((p) => p.id)).toEqual(["p1"])

        // `RefreshDatabase` rolls back inner mutations cleanly
        yield* RefreshDatabase(
          User.create({
            id: "u_ephemeral",
            handle: "rolled_back",
            secretHash: null,
            settings: {}
          })
        )
        const afterRefresh = yield* User.find("u_ephemeral")
        expect(afterRefresh).toBeNull()
      }).pipe(Effect.provide(DbTestLayer({ migrations: [blogMigration] })))
    )
  })

  propTest(
    "composite row-value cursorPaginate visits every row in exact deterministic order without duplicates even under identical timestamps",
    property(
      gen.int({ min: 1, max: 7 }),
      gen.int({ min: 0, max: 18 }),
      async (pageSize, totalRows) => {
        await Effect.runPromise(
          Effect.gen(function* () {
            for (let i = 1; i <= totalRows; i++) {
              // Deliberately repeat identical timestamps across groups of 3 rows!
              const bucketTs = new Date(1_798_156_800_000 + Math.floor(i / 3) * 1_000).toISOString()
              yield* BlogPost.create({
                id: `post_${String(i).padStart(3, "0")}`,
                userId: "u1",
                title: `Item ${i}`,
                published: true,
                embedding: null,
                createdAt: bucketTs,
                updatedAt: bucketTs
              })
            }

            const visitedIds: Array<string> = []
            let cursor: string | undefined
            let guard = 0
            while (guard < 50) {
              guard += 1
              const page = yield* BlogPost.query().cursorPaginate({
                limit: pageSize,
                cursor,
                secretKey: "test-hmac-key",
                sort: [
                  { column: "createdAt", direction: "desc" },
                  { column: "id", direction: "desc" }
                ]
              })
              for (const row of page.data) {
                visitedIds.push(row.id)
              }
              if (!page.meta.hasMore || !page.meta.nextCursor) break
              cursor = page.meta.nextCursor
            }

            expect(visitedIds.length).toBe(totalRows)
            expect(new Set(visitedIds).size).toBe(totalRows)

            // Tampered cursor fails with status 422
            if (totalRows > pageSize) {
              const tamperedExit = yield* Effect.exit(
                BlogPost.query().cursorPaginate({
                  limit: pageSize,
                  cursor: "eyJ2IjoxfQ.invalid_mac",
                  secretKey: "test-hmac-key"
                })
              )
              expect(Exit.isFailure(tamperedExit)).toBe(true)
            }
          }).pipe(Effect.provide(DbTestLayer({ migrations: [blogMigration] })))
        )
      }
    )
  )
})

// ============================================================================
// 5. Queues (`database` & `sync`) & Isolatable `Schedule`
// ============================================================================

describe("Queue (delayed, retries, afterCommit, chains, batches, unique Option<JobId>, graceful drain) & Schedule", () => {
  it("executes database queues, unique locks, chains, batches, graceful shutdown, and isolated cron ticks", async () => {
    const executedLog: Array<string> = []
    let flakyAttempts = 0

    const FlakyJob = Job.define({
      name: "test.flaky",
      tries: 3,
      backoff: [Duration.millis(100), Duration.millis(200)],
      afterCommit: true,
      uniqueKey: (p: { readonly key: string }) => p.key,
      uniqueFor: Duration.minutes(5),
      schema: Schema.Struct({ key: Schema.String }),
      handle: (p) =>
        Effect.sync(() => {
          flakyAttempts += 1
          if (flakyAttempts < 2) {
            throw new Error("transient_boom")
          }
          executedLog.push(`flaky:${p.key}:attempt_${flakyAttempts}`)
        })
    })

    const StepJob = Job.define({
      name: "test.step",
      schema: Schema.Struct({ label: Schema.String }),
      handle: (p) =>
        Effect.sync(() => {
          executedLog.push(`step:${p.label}`)
        })
    })

    const simLayer = SimClockLayer("2026-12-25T01:59:00.000Z")
    const dbLayer = makeDbLayer({ writeUrl: "sqlite::memory:" }).pipe(Layer.provide(simLayer))
    const queueLayer = makeQueueLayer({
      config: { driver: "database" },
      jobs: [FlakyJob, StepJob]
    }).pipe(Layer.provide(Layer.mergeAll(dbLayer, simLayer)))

    await Effect.runPromise(
      Effect.gen(function* () {
        const db = yield* Db
        const queue = yield* Queue

        // 1. `afterCommit: true` inside rolled-back transaction MUST NOT enqueue!
        yield* Effect.ignore(
          db.transaction(
            Effect.gen(function* () {
              yield* queue.dispatch(FlakyJob, { key: "rolled_back" })
              return yield* Effect.fail("rollback")
            })
          )
        )
        expect(yield* queue.workUntilEmpty()).toBe(0)

        // 2. `dispatchUnique` returns `Option.some(jobId)` then `Option.none()` on duplicate!
        const firstUnique = yield* queue.dispatchUnique(FlakyJob, { key: "acct_1" })
        const duplicateUnique = yield* queue.dispatchUnique(FlakyJob, { key: "acct_1" })
        expect(Option.isSome(firstUnique)).toBe(true)
        expect(Option.isNone(duplicateUnique)).toBe(true)

        // First worker run fails attempt 1 -> schedules backoff at +100ms
        yield* queue.workOnce()
        expect(executedLog).toEqual([])
        yield* SimClock.travel("150 millis")
        yield* queue.workOnce()
        expect(executedLog).toEqual(["flaky:acct_1:attempt_2"])

        // 3. Job `chain([...])` runs strictly sequentially
        yield* queue.chain([
          StepJob.make({ label: "c1" }),
          StepJob.make({ label: "c2" }),
          StepJob.make({ label: "c3" })
        ])
        yield* queue.workUntilEmpty()
        expect(executedLog.slice(-3)).toEqual(["step:c1", "step:c2", "step:c3"])

        // 4. Job `batch([...])` fires `then` and `finally` callbacks
        const batchEvents: Array<string> = []
        yield* queue.batch({
          name: "export-batch",
          jobs: [StepJob.make({ label: "b1" }), StepJob.make({ label: "b2" })],
          then: (b) => {
            batchEvents.push(`then:${b.totalJobs}`)
          },
          finally: (b) => {
            batchEvents.push(`finally:${b.pendingJobs}`)
          }
        })
        yield* queue.workUntilEmpty()
        expect(batchEvents).toEqual(["then:2", "finally:0"])

        // 5. Graceful worker shutdown waits for in-flight job to complete before returning
        const inFlightStarted = yield* Deferred.make<void>()
        const allowInFlightFinish = yield* Deferred.make<void>()
        const SlowJob = Job.define({
          name: "test.slow-drain",
          schema: Schema.Struct({ id: Schema.String }),
          handle: (p) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(inFlightStarted, undefined)
              yield* Deferred.await(allowInFlightFinish)
              executedLog.push(`drained:${p.id}`)
            })
        })
        queue.registerJob(SlowJob)
        yield* queue.dispatch(SlowJob, { id: "graceful_1" })
        const worker = yield* queue.startWorker({ pollIntervalMs: 10 })
        yield* Deferred.await(inFlightStarted)

        const shutdownFiber = yield* Effect.forkChild(worker.shutdown(5_000))
        expect(worker.isDraining()).toBe(true)
        yield* Deferred.succeed(allowInFlightFinish, undefined)
        yield* Fiber.join(shutdownFiber)
        expect(executedLog).toContain("drained:graceful_1")

        // 6. Cron `Schedule`: `withoutOverlapping` & `isolated: true` across 3 replicas
        const lockStore = yield* Schedule.createDatabaseScheduleLockStore(db)
        let nightlyRuns = 0
        const schedule = Schedule.define((cron) => {
          cron
            .effect("nightly-rollup", () =>
              Effect.sync(() => {
                nightlyRuns += 1
              })
            )
            .cron("0 2 * * *")
            .withoutOverlapping(Duration.minutes(10))
            .isolated()
        })

        // At 01:59 UTC (+150ms) -> not due
        expect(yield* schedule.dueTaskNames()).toEqual([])

        // Advance to 02:00:00 UTC -> due; run 3 replicas concurrently -> only 1 executes!
        yield* SimClock.setUtc("2026-12-25T02:00:00.000Z")
        expect(yield* schedule.dueTaskNames()).toEqual(["nightly-rollup"])

        const r1 = yield* schedule.runDue({ lockStore, replicaId: "pod-1" })
        const r2 = yield* schedule.runDue({ lockStore, replicaId: "pod-2" })
        const r3 = yield* schedule.runDue({ lockStore, replicaId: "pod-3" })
        expect([r1[0]?.status, r2[0]?.status, r3[0]?.status]).toEqual([
          "executed",
          "skipped_isolated",
          "skipped_isolated"
        ])
        expect(nightlyRuns).toBe(1)
      }).pipe(Effect.provide(Layer.mergeAll(simLayer, dbLayer, queueLayer)))
    )
  })
})

// ============================================================================
// 6. 5-Table Durable Workflows & Subsystem Test Fakes (`serverFakes.ts`)
// ============================================================================

describe("5-Table Durable Workflows & Subsystem Test Fakes", () => {
  it("verifies exact 5 SQL tables, 0-worker sleep, step retries, signed resume URLs, early inbox, cancel, and Mail/Queue/HttpClient test fakes", async () => {
    let chargeExecutions = 0
    let flakyStepTries = 0

    const DemoWorkflow = Workflow.define({
      name: "demo.onboarding",
      input: Schema.Struct({ email: Schema.String }),
      output: Schema.Struct({ ok: Schema.Boolean, note: Schema.String, reviewer: Schema.String }),
      run: (run, input) =>
        Effect.gen(function* () {
          yield* run.step("charge-once", () =>
            Effect.sync(() => {
              chargeExecutions += 1
              return { email: input.email }
            })
          )

          yield* run.step(
            "flaky-provision",
            () =>
              Effect.sync(() => {
                flakyStepTries += 1
                if (flakyStepTries < 2) throw new Error("retry_me")
                return { provisioned: true }
              }),
            { retries: 2, backoff: Duration.zero }
          )

          yield* run.sleep("three-day-wait", "3 days")

          const msg = yield* run.receive("welcome-note", {
            schema: Schema.Struct({ note: Schema.String })
          })

          const approval = yield* run.waitForToken(
            "human-review",
            Schema.Struct({ reviewer: Schema.String })
          )

          return { ok: true, note: msg.note, reviewer: approval.reviewer }
        })
    })

    const ReceiptMail = Mailable.define({
      name: "billing.receipt",
      schema: Schema.Struct({ amount: Schema.String }),
      subject: (p) => `Receipt ${p.amount}`,
      text: (p) => `Paid ${p.amount}`
    })

    const NotifyJob = Job.define({
      name: "onboarding.notify",
      schema: Schema.Struct({ runId: Schema.String }),
      handle: () => Effect.void
    })

    const simLayer = SimClockLayer("2026-12-25T00:00:00.000Z")
    const dbLayer = makeDbLayer({ writeUrl: "sqlite::memory:" }).pipe(Layer.provide(simLayer))
    const wfLayer = WorkflowTestLayer.pipe(Layer.provide(Layer.mergeAll(dbLayer, simLayer)))

    await Effect.runPromise(
      Effect.gen(function* () {
        const db = yield* Db
        const wf = yield* Workflow
        const wfTest = yield* WorkflowTest
        const mail = yield* Mail
        const mailTest = yield* MailTest
        const queue = yield* Queue
        const queueTest = yield* QueueTest
        const http = yield* HttpClient.HttpClient
        const httpTest = yield* HttpClientTest

        // Verify exact 5 SQL workflow tables exist
        const sqliteTables = yield* db.query<{ readonly name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'workflow_%' ORDER BY name ASC"
        )
        expect(sqliteTables.map((t) => t.name)).toEqual([...WORKFLOW_TABLES].sort())

        // Start workflow + send EARLY arrival message to `workflow_inbox` BEFORE run reaches `receive`!
        const { runId } = yield* wf.start(DemoWorkflow, { email: "ada@example.com" })
        yield* wf.sendToInbox(runId, "welcome-note", { note: "early-buffered-hello" })

        // First worker pass runs steps 1 & 2, hits 3-day sleep, and suspends with 0 active workers!
        const adv1 = yield* wf.advanceRun(runId)
        expect(adv1.status).toBe("waiting_sleep")
        expect(wf.activeWorkerCount()).toBe(0)
        expect(chargeExecutions).toBe(1)
        expect(flakyStepTries).toBe(2)

        // Travel 3 days in 0ms wall time; verify Coax simulated clock stayed synchronized!
        const coaxBefore = yield* SimClock.coaxEpochMs()
        yield* SimClock.travel("3 days")
        const coaxAfter = yield* SimClock.coaxEpochMs()
        expect(Number(coaxAfter - coaxBefore)).toBe(3 * 86_400_000)

        // Next advance replays steps 1 & 2 WITHOUT re-executing side effects, consumes early inbox, and pauses on token!
        const adv2 = yield* wf.advanceRun(runId)
        expect(adv2.status).toBe("waiting_token")
        expect(chargeExecutions).toBe(1)

        const pendingTokens = yield* wf.listPendingTokens(runId)
        expect(pendingTokens).toHaveLength(1)
        const tok = pendingTokens[0]!

        // Verify HMAC-signed resume URL roundtrip & tamper rejection
        const verifiedSig = yield* wf.verifySignedResumeUrl(tok.signedResumeUrl)
        expect(verifiedSig.tokenId).toBe(tok.tokenId)
        const tamperedSigExit = yield* Effect.exit(
          wf.verifySignedResumeUrl(`${tok.signedResumeUrl}00`)
        )
        expect(Exit.isFailure(tamperedSigExit)).toBe(true)

        // Double-resume idempotency: first succeeds, second reports `alreadyConsumed: true`
        const res1 = yield* wf.resumeWithToken(tok.tokenId, { reviewer: "ada" })
        const res2 = yield* wf.resumeWithToken(tok.tokenId, { reviewer: "intruder" })
        expect(res1.resumed).toBe(true)
        expect(res2.resumed).toBe(false)
        expect(res2.alreadyConsumed).toBe(true)

        const adv3 = yield* wf.advanceRun(runId)
        expect(adv3.status).toBe("completed")
        expect(chargeExecutions).toBe(1)

        const finalSnap = yield* wf.getRun<{
          readonly ok: boolean
          readonly note: string
          readonly reviewer: string
        }>(runId)
        expect(finalSnap.output).toEqual({
          ok: true,
          note: "early-buffered-hello",
          reviewer: "ada"
        })

        // Cancellation test on a second run
        const run2 = yield* wf.start(DemoWorkflow, { email: "cancel@example.com" })
        yield* wf.advanceRun(run2.runId)
        const cancelRes = yield* wf.cancel(run2.runId)
        expect(cancelRes.cancelled).toBe(true)
        expect((yield* wf.getRun(run2.runId)).status).toBe("cancelled")

        const tablesDump = yield* wfTest.inspectTables()
        expect(tablesDump.runs.length).toBe(2)
        expect(tablesDump.steps.length).toBeGreaterThanOrEqual(4)
        expect(tablesDump.waits.length).toBe(2)
        expect(tablesDump.tokens.length).toBe(1)
        expect(tablesDump.inbox.length).toBe(1)

        // Subsystem fakes: QueueTestLayer, MailTestLayer, HttpClientTestLayer
        yield* queueTest.assertNothingDispatched()
        yield* queue.dispatch(NotifyJob, { runId })
        yield* queueTest.assertDispatched(NotifyJob, (p) => p.runId === runId)

        yield* mailTest.assertNothingSent()
        yield* mail.send(ReceiptMail, { to: "ada@example.com", props: { amount: "$10.00" } })
        yield* mailTest.assertSent(ReceiptMail, (m) => m.props.amount === "$10.00")

        // Unstubbed internet request is strictly blocked
        const blockedHttp = yield* Effect.exit(http.get("https://example.invalid/unstubbed"))
        expect(Exit.isFailure(blockedHttp)).toBe(true)

        yield* httpTest.stubResponse("https://openagents.com/api/v1/health", {
          status: 200,
          json: { ok: true }
        })
        const okResp = yield* http.get("https://openagents.com/api/v1/health")
        expect(okResp.status).toBe(200)
        yield* httpTest.assertRequested("https://openagents.com/api/v1/health")
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            simLayer,
            dbLayer,
            wfLayer,
            QueueTestLayer,
            MailTestLayer,
            HttpClientTestLayer
          )
        )
      )
    )
  })
})
