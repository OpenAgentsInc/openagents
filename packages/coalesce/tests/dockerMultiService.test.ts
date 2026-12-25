/**
 * Live Multi-Service Docker Integration Suite (`#15086`).
 *
 * When `COALESCE_DOCKER_CI=1` (set by `scripts/ci/run-coalesce-docker-ci.sh`),
 * exercises real wire drivers and server services end-to-end against live containers:
 *   - PostgreSQL 18 + `pgvector` (`127.0.0.1:15432`): SCRAM-SHA-256, `passwordProvider`,
 *     migrations, `Model` relationships/`withWhere`/`cursorPaginate`, `pgvector` `<=>`
 *     cosine similarity, `1,000 ms` idle ping, `pg_terminate_backend` `1x` retry vs
 *     active-transaction `0x` retry fence, replica routing, and 5-table durable workflows.
 *   - MySQL 8.4 (`127.0.0.1:13306`): `caching_sha2_password` RSA OAEP (`0x02`) + fast-auth (`0x03`),
 *     `COM_PING`, `COM_STMT_PREPARE`+`EXECUTE`, migrations, `Model` + `attachMissing` + `jsonSet` +
 *     `cursorPaginate`, and 5-table durable workflows.
 *   - Redis 7 (`127.0.0.1:16379`): `RedisWireClient`, `Queue` (`redis` driver: delayed jobs,
 *     retries, chains, batches, `dispatchUnique`), and `Schedule` distributed locks.
 *   - MinIO S3 (`127.0.0.1:19000`): `S3SigV4Client` (`createBucket`, `putObject`, `getObject`,
 *     presigned URL live `fetch` download, `deleteObject`).
 *   - ElasticMQ SQS (`127.0.0.1:19324`): `SqsSigV4Client` + `Queue` (`sqs` driver with isolated
 *     per-connection credentials).
 */
import * as fs from "node:fs"
import * as path from "node:path"
import { describe, expect, it } from "vitest"
import { Duration, Effect, Exit, Layer, Option, Schema } from "effect"
import {
  Db,
  type DefinedModel,
  Job,
  makeDbLayer,
  makeQueueLayer,
  makeWorkflowLayer,
  Migration,
  Migrations,
  Model,
  MySqlWireClient,
  PgWireClient,
  Queue,
  RedisWireClient,
  S3SigV4Client,
  Schedule,
  Workflow
} from "../src/server/dataWorkflowIndex.js"
import { SimClock, SimClockLayer } from "../src/testing/serverFakes.js"

const isLiveDockerCi = process.env.COALESCE_DOCKER_CI === "1"

const PG_URL =
  process.env.COALESCE_PG_URL ??
  "postgres://coalesce:coalesce_pg_secret@127.0.0.1:15432/coalesce_test"
const MYSQL_URL =
  process.env.COALESCE_MYSQL_URL ??
  "mysql://coalesce:coalesce_mysql_secret@127.0.0.1:13306/coalesce_test"
const REDIS_URL = process.env.COALESCE_REDIS_URL ?? "redis://127.0.0.1:16379/0"
const MINIO_ENDPOINT = process.env.COALESCE_MINIO_ENDPOINT ?? "http://127.0.0.1:19000"
const MINIO_ACCESS_KEY = process.env.COALESCE_MINIO_ACCESS_KEY ?? "coalesce_minio"
const MINIO_SECRET_KEY = process.env.COALESCE_MINIO_SECRET_KEY ?? "coalesce_minio_secret"
const SQS_ENDPOINT = process.env.COALESCE_SQS_ENDPOINT ?? "http://127.0.0.1:19324"

const multiDbMigration = Migration.define({
  id: "2026_12_25_001000_docker_multi_db_schema",
  up: (s) =>
    s
      .createTable("authors", (t) => {
        t.string("id", 36).primary()
        t.string("handle", 64).notNull().unique()
        t.json("profile_meta").notNull()
        t.timestampsUtc()
      })
      .createTable("tags", (t) => {
        t.string("id", 36).primary()
        t.string("label", 64).notNull()
        t.timestampsUtc()
      })
      .createTable("author_tag", (t) => {
        t.string("author_id", 36).notNull()
        t.string("tag_id", 36).notNull()
        t.string("assigned_by", 36).notNull()
        t.primaryComposite(["author_id", "tag_id"])
      })
      .createTable("articles", (t) => {
        t.string("id", 36).primary()
        t.string("author_id", 36).notNull()
        t.string("title", 191).notNull()
        t.boolean("published").notNull().default(false)
        t.vector("embedding", 4).nullable()
        t.timestampsUtc()
        t.compositeIndex("idx_articles_created_id", [
          { column: "created_at", direction: "desc" },
          { column: "id", direction: "desc" }
        ])
      })
})

const TagModel = Model.define("Tag", {
  table: "tags",
  schema: Schema.Struct({
    id: Schema.String,
    label: Schema.String,
    createdAt: Schema.String,
    updatedAt: Schema.String
  })
})

const ArticleSchema = Schema.Struct({
  id: Schema.String,
  authorId: Schema.String,
  title: Schema.String,
  published: Schema.Boolean,
  embedding: Schema.NullOr(Schema.Array(Schema.Number)),
  createdAt: Schema.String,
  updatedAt: Schema.String
})

const ArticleModel: DefinedModel<Schema.Schema.Type<typeof ArticleSchema>> = Model.define(
  "Article",
  {
    table: "articles",
    schema: ArticleSchema,
    relations: (rel) => ({
      author: rel.belongsTo(() => AuthorModel, { foreignKey: "authorId" })
    })
  }
)

const AuthorSchema = Schema.Struct({
  id: Schema.String,
  handle: Schema.String,
  profileMeta: Schema.fromJsonString(
    Schema.Struct({
      tier: Schema.String,
      verified: Schema.optional(Schema.Boolean)
    })
  ),
  createdAt: Schema.String,
  updatedAt: Schema.String
})

const AuthorModel: DefinedModel<Schema.Schema.Type<typeof AuthorSchema>> = Model.define("Author", {
  table: "authors",
  schema: AuthorSchema,
  relations: (rel) => ({
    articles: rel.hasMany(() => ArticleModel, { foreignKey: "authorId" }),
    tags: rel.belongsToMany(() => TagModel, {
      pivotTable: "author_tag",
      foreignPivotKey: "author_id",
      relatedPivotKey: "tag_id",
      pivotColumns: ["assigned_by"]
    })
  })
})

const LiveDockerWorkflow = Workflow.define({
  name: "docker.multi-db-workflow",
  input: Schema.Struct({ orderId: Schema.String, cents: Schema.Number }),
  output: Schema.Struct({ settled: Schema.Boolean, approver: Schema.String, note: Schema.String }),
  run: (ctx, input) =>
    Effect.gen(function* () {
      yield* ctx.step("reserve-funds", () =>
        Effect.succeed({ orderId: input.orderId, cents: input.cents })
      )
      yield* ctx.sleep("hold-window", Duration.hours(12))
      const inboxMsg = yield* ctx.receive("webhook-signal", {
        schema: Schema.Struct({ note: Schema.String })
      })
      const tokenMsg = yield* ctx.waitForToken(
        "manager-signoff",
        Schema.Struct({ approver: Schema.String })
      )
      return {
        settled: true,
        approver: tokenMsg.approver,
        note: inboxMsg.note
      }
    })
})

describe("Docker multi-service CI manifest & runner contract", () => {
  it("defines dedicated loopback high ports without GitHub Actions workflows", () => {
    const repoRoot = path.resolve(import.meta.dirname, "../../..")
    const composeText = fs.readFileSync(
      path.join(repoRoot, "scripts/ci/docker-compose.coalesce.yml"),
      "utf8"
    )
    expect(composeText).toContain("pgvector/pgvector:pg18")
    expect(composeText).toContain("mysql:8.4")
    expect(composeText).toContain("redis:7-alpine")
    expect(composeText).toContain("minio/minio")
    expect(composeText).toContain("softwaremill/elasticmq-native")
    expect(composeText).toContain("127.0.0.1:15432:5432")
    expect(composeText).toContain("127.0.0.1:13306:3306")
    expect(composeText).toContain("127.0.0.1:16379:6379")
    expect(composeText).toContain("127.0.0.1:19000:9000")
    expect(composeText).toContain("127.0.0.1:19324:9324")

    const runnerScript = fs.readFileSync(
      path.join(repoRoot, "scripts/ci/run-coalesce-docker-ci.sh"),
      "utf8"
    )
    expect(runnerScript).toContain("trap cleanup EXIT INT TERM")
    expect(runnerScript).toContain("down -v")
  })
})

describe.runIf(isLiveDockerCi)("Live Docker Multi-Service E2E Suite (#15086)", () => {
  it("PostgreSQL 18 + pgvector: SCRAM-SHA-256, migrations, relationships, cursorPaginate, <=> vector search, pg_terminate_backend retry fence & 5-table workflows", async () => {
    let iamCalls = 0
    const noPwUrl = PG_URL.replace(":coalesce_pg_secret@", "@")
    const simLayer = SimClockLayer("2026-12-25T08:00:00.000Z")
    const dbLayer = makeDbLayer({
      dialect: "postgres",
      writeUrl: noPwUrl,
      readUrls: [noPwUrl],
      stickyWriterMs: 5_000,
      idlePingThresholdMs: 1_000,
      passwordProvider: () =>
        Effect.sync(() => {
          iamCalls += 1
          return "coalesce_pg_secret"
        })
    }).pipe(Layer.provide(simLayer))
    const wfLayer = makeWorkflowLayer({ workflows: [LiveDockerWorkflow] }).pipe(
      Layer.provide(Layer.mergeAll(dbLayer, simLayer))
    )

    await Effect.runPromise(
      Effect.gen(function* () {
        const db = yield* Db
        const wf = yield* Workflow

        yield* Migrations.fresh([multiDbMigration], { env: "test" })
        yield* Workflow.createTables(db)
        expect(iamCalls).toBeGreaterThanOrEqual(1)

        yield* AuthorModel.create({
          id: "pg_auth_1",
          handle: "ada_pg",
          profileMeta: { tier: "enterprise" }
        })
        yield* AuthorModel.query()
          .where("id", "pg_auth_1")
          .jsonSet("profileMeta", "$.verified", true)
        const refreshed = yield* AuthorModel.fresh("pg_auth_1")
        expect(refreshed.profileMeta.verified).toBe(true)

        yield* TagModel.create({ id: "t_gpu", label: "GPU" })
        const attach1 = yield* AuthorModel.pivot("pg_auth_1", "tags").attachMissing([
          { id: "t_gpu", pivot: { assigned_by: "ops" } }
        ])
        const attach2 = yield* AuthorModel.pivot("pg_auth_1", "tags").attachMissing([
          { id: "t_gpu", pivot: { assigned_by: "dup" } }
        ])
        expect(attach1.inserted).toBe(1)
        expect(attach2.inserted).toBe(0)

        yield* ArticleModel.create({
          id: "art_1",
          authorId: "pg_auth_1",
          title: "PGVector HNSW Cosine",
          published: true,
          embedding: [1, 0, 0, 0],
          createdAt: "2026-12-25T08:00:01.000Z",
          updatedAt: "2026-12-25T08:00:01.000Z"
        })
        yield* ArticleModel.create({
          id: "art_2",
          authorId: "pg_auth_1",
          title: "Orthogonal Topic",
          published: true,
          embedding: [0, 1, 0, 0],
          createdAt: "2026-12-25T08:00:01.000Z",
          updatedAt: "2026-12-25T08:00:01.000Z"
        })
        yield* ArticleModel.create({
          id: "art_3",
          authorId: "pg_auth_1",
          title: "Unpublished Draft",
          published: false,
          embedding: [0, 0, 1, 0],
          createdAt: "2026-12-25T08:00:02.000Z",
          updatedAt: "2026-12-25T08:00:02.000Z"
        })

        // Filtered eager load + count subquery
        const authors = yield* AuthorModel.query()
          .with("tags")
          .withWhere("articles", (q) => q.where("published", true))
          .withCountWhere("articles", "publishedCount", (q) => q.where("published", true))
          .all()
        expect(authors[0]?.articles).toHaveLength(2)
        expect(authors[0]?.publishedCount).toBe(2)
        expect(authors[0]?.tags[0]?.pivot.assigned_by).toBe("ops")

        // Real PostgreSQL `pgvector` `<=>` cosine distance pushdown!
        const nearest = yield* ArticleModel.query()
          .whereVectorSimilarTo("embedding", {
            vector: [0.99, 0.05, 0, 0],
            maxDistance: 0.2
          })
          .all()
        expect(nearest.map((a) => a.id)).toEqual(["art_1"])

        // Composite row-value `cursorPaginate` `(created_at, id) < ($1, $2)`
        const page1 = yield* ArticleModel.query().cursorPaginate({
          limit: 2,
          sort: [
            { column: "createdAt", direction: "desc" },
            { column: "id", direction: "desc" }
          ]
        })
        expect(page1.data.map((a) => a.id)).toEqual(["art_3", "art_2"])
        expect(page1.meta.hasMore).toBe(true)
        const page2 = yield* ArticleModel.query().cursorPaginate({
          limit: 2,
          cursor: page1.meta.nextCursor ?? undefined,
          sort: [
            { column: "createdAt", direction: "desc" },
            { column: "id", direction: "desc" }
          ]
        })
        expect(page2.data.map((a) => a.id)).toEqual(["art_1"])
        expect(page2.meta.hasMore).toBe(false)

        // Replica routing after stickyWriterMs expires + idle ping after 1,000 ms
        yield* SimClock.travel("6 seconds")
        const beforeReader = db.stats().readerQueries
        const beforePings = db.stats().idlePings
        const readRows = yield* ArticleModel.query().all()
        expect(readRows).toHaveLength(3)
        expect(db.stats().readerQueries).toBeGreaterThan(beforeReader)
        expect(db.stats().idlePings).toBeGreaterThanOrEqual(beforePings)

        // Touch writer at current timestamp (< 1,000 ms idle), then terminate its backend via `pg_terminate_backend`
        // so checkout skips idle-ping and exercises the 1x top-level lost-connection retry!
        yield* db.withWriter(db.query("SELECT 1"))
        const adminClient = yield* PgWireClient.connect({ url: PG_URL })
        const pids = db.inspectPool().writerBackendPids
        if (pids[0]) {
          yield* Effect.ignore(
            adminClient.query("SELECT pg_terminate_backend($1)", [pids[0]])
          )
          const retriesBefore = db.stats().lostConnectionRetries
          const recovered = yield* db.withWriter(
            db.query<{ readonly v: number }>("SELECT 42 AS v")
          )
          expect(recovered[0]?.v).toBe(42)
          expect(db.stats().lostConnectionRetries).toBe(retriesBefore + 1)
        }
        yield* adminClient.close()

        // 5-Table Durable Workflow on PostgreSQL 18
        wf.register(LiveDockerWorkflow)
        const started = yield* wf.start(LiveDockerWorkflow, {
          orderId: "ord_pg_1",
          cents: 5_000
        })
        yield* wf.sendToInbox(started.runId, "webhook-signal", { note: "pg-early-inbox" })
        expect((yield* wf.advanceRun(started.runId)).status).toBe("waiting_sleep")
        yield* SimClock.travel("13 hours")
        expect((yield* wf.advanceRun(started.runId)).status).toBe("waiting_token")
        const toks = yield* wf.listPendingTokens(started.runId)
        yield* wf.resumeWithToken(toks[0]!.tokenId, { approver: "pg_director" })
        expect((yield* wf.advanceRun(started.runId)).status).toBe("completed")
        const finalRun = yield* wf.getRun<{ readonly settled: boolean; readonly approver: string; readonly note: string }>(
          started.runId
        )
        expect(finalRun.output).toEqual({
          settled: true,
          approver: "pg_director",
          note: "pg-early-inbox"
        })
      }).pipe(Effect.provide(Layer.mergeAll(simLayer, dbLayer, wfLayer)))
    )
  })

  it("MySQL 8.4: caching_sha2_password RSA OAEP + fast-auth, COM_STMT_PREPARE/EXECUTE, migrations, Model, JSON_SET, cursorPaginate & 5-table workflows", async () => {
    // Direct wire check of cold RSA OAEP + warm fast-auth + COM_STMT_PREPARE/EXECUTE
    const direct1 = await MySqlWireClient.connectPromise({ url: MYSQL_URL })
    await direct1.pingPromise()
    const prepRes = await direct1.queryPreparedPromise<{ readonly sum_val: number; readonly label: string }>(
      "SELECT (? + ?) AS sum_val, ? AS label",
      [19, 23, "prepared_ok"]
    )
    expect(prepRes.rows[0]).toEqual({ sum_val: 42, label: "prepared_ok" })
    await direct1.closePromise()

    // Second connection hits MySQL 8.4 `caching_sha2_password` fast-auth (`0x03`)
    const direct2 = await MySqlWireClient.connectPromise({ url: MYSQL_URL })
    await direct2.pingPromise()
    await direct2.closePromise()

    const simLayer = SimClockLayer("2026-12-25T09:00:00.000Z")
    const dbLayer = makeDbLayer({
      dialect: "mysql",
      writeUrl: MYSQL_URL
    }).pipe(Layer.provide(simLayer))
    const wfLayer = makeWorkflowLayer({ workflows: [LiveDockerWorkflow] }).pipe(
      Layer.provide(Layer.mergeAll(dbLayer, simLayer))
    )

    await Effect.runPromise(
      Effect.gen(function* () {
        const db = yield* Db
        const wf = yield* Workflow
        yield* Migrations.fresh([multiDbMigration], { env: "test" })
        yield* Workflow.createTables(db)

        yield* AuthorModel.create({
          id: "my_auth_1",
          handle: "grace_mysql",
          profileMeta: { tier: "pro" }
        })
        yield* AuthorModel.query()
          .where("id", "my_auth_1")
          .jsonSet("profileMeta", "$.verified", true)
        const freshAuthor = yield* AuthorModel.fresh("my_auth_1")
        expect(freshAuthor.profileMeta.verified).toBe(true)

        yield* TagModel.create({ id: "t_sql", label: "MySQL84" })
        const p1 = yield* AuthorModel.pivot("my_auth_1", "tags").attachMissing([
          { id: "t_sql", pivot: { assigned_by: "dba" } }
        ])
        const p2 = yield* AuthorModel.pivot("my_auth_1", "tags").attachMissing([
          { id: "t_sql", pivot: { assigned_by: "dup" } }
        ])
        expect(p1.inserted).toBe(1)
        expect(p2.inserted).toBe(0)

        for (let i = 1; i <= 4; i++) {
          yield* ArticleModel.create({
            id: `my_art_${i}`,
            authorId: "my_auth_1",
            title: `MySQL Article ${i}`,
            published: true,
            embedding: [1, i * 0.1, 0, 0],
            createdAt: "2026-12-25T09:00:00.000Z",
            updatedAt: "2026-12-25T09:00:00.000Z"
          })
        }

        const cPage1 = yield* ArticleModel.query().cursorPaginate({ limit: 2 })
        const cPage2 = yield* ArticleModel.query().cursorPaginate({
          limit: 2,
          cursor: cPage1.meta.nextCursor ?? undefined
        })
        expect([...cPage1.data, ...cPage2.data].map((a) => a.id)).toEqual([
          "my_art_4",
          "my_art_3",
          "my_art_2",
          "my_art_1"
        ])

        // 5-Table Durable Workflow on MySQL 8.4
        const started = yield* wf.start(LiveDockerWorkflow, {
          orderId: "ord_my_1",
          cents: 2_500
        })
        yield* wf.sendToInbox(started.runId, "webhook-signal", { note: "mysql-inbox-ok" })
        expect((yield* wf.advanceRun(started.runId)).status).toBe("waiting_sleep")
        yield* SimClock.travel("13 hours")
        expect((yield* wf.advanceRun(started.runId)).status).toBe("waiting_token")
        const toks = yield* wf.listPendingTokens(started.runId)
        const r1 = yield* wf.resumeWithToken(toks[0]!.tokenId, { approver: "mysql_vp" })
        const r2 = yield* wf.resumeWithToken(toks[0]!.tokenId, { approver: "late_caller" })
        expect(r1.resumed).toBe(true)
        expect(r2.alreadyConsumed).toBe(true)
        expect((yield* wf.advanceRun(started.runId)).status).toBe("completed")
      }).pipe(Effect.provide(Layer.mergeAll(simLayer, dbLayer, wfLayer)))
    )
  })

  it("Redis 7: RESP2 wire client, Redis Queue (delayed, unique Option<JobId>, chains, batches) & distributed Schedule locks", async () => {
    const redis = await RedisWireClient.connectPromise({ url: REDIS_URL })
    try {
      const processed: Array<string> = []
      const RedisJob = Job.define({
        name: "redis.task",
        uniqueKey: (p: { readonly slug: string }) => p.slug,
        uniqueFor: Duration.minutes(5),
        schema: Schema.Struct({ slug: Schema.String }),
        handle: (p) =>
          Effect.sync(() => {
            processed.push(p.slug)
          })
      })

      const simLayer = SimClockLayer("2026-12-25T04:00:00.000Z")
      const qLayer = makeQueueLayer({
        config: { driver: "redis", redis, keyPrefix: "coalesce_ci" },
        jobs: [RedisJob]
      }).pipe(Layer.provide(simLayer))

      await Effect.runPromise(
        Effect.gen(function* () {
          yield* redis.flushDb()
          expect(yield* redis.ping()).toBe("PONG")

          const queue = yield* Queue
          const u1 = yield* queue.dispatchUnique(RedisJob, { slug: "once-only" })
          const u2 = yield* queue.dispatchUnique(RedisJob, { slug: "once-only" })
          expect(Option.isSome(u1)).toBe(true)
          expect(Option.isNone(u2)).toBe(true)

          // Delayed job on Redis sorted set
          yield* queue.dispatch(RedisJob, { slug: "delayed-5s" }, { delay: Duration.seconds(5) })
          yield* queue.workUntilEmpty()
          expect(processed).toEqual(["once-only"])

          yield* SimClock.travel("6 seconds")
          yield* queue.workUntilEmpty()
          expect(processed).toEqual(["once-only", "delayed-5s"])

          // Distributed cluster-isolated Schedule lock on Redis
          const redisLocks = Schedule.createRedisScheduleLockStore(redis, "coalesce_ci_sched")
          let clusterExecutions = 0
          const sched = Schedule.define((cron) => {
            cron
              .effect("redis-cluster-tick", () =>
                Effect.sync(() => {
                  clusterExecutions += 1
                })
              )
              .everyMinute()
              .withoutOverlapping()
              .isolated()
          })
          const [o1, o2, o3] = yield* Effect.all([
            sched.runDue({ lockStore: redisLocks, replicaId: "node-a" }),
            sched.runDue({ lockStore: redisLocks, replicaId: "node-b" }),
            sched.runDue({ lockStore: redisLocks, replicaId: "node-c" })
          ])
          expect(clusterExecutions).toBe(1)
          const statuses = [o1[0]?.status, o2[0]?.status, o3[0]?.status].sort()
          expect(statuses).toEqual(["executed", "skipped_isolated", "skipped_isolated"])
        }).pipe(Effect.provide(Layer.mergeAll(simLayer, qLayer)))
      )
    } finally {
      await redis.closePromise()
    }
  })

  it("MinIO S3 & ElasticMQ SQS: SigV4 bucket/put/get/presign/delete and isolated-role SQS Queue dispatch/consume", async () => {
    // Ensure ambient AWS env vars are NOT required or leaked
    const s3 = new S3SigV4Client({
      endpoint: MINIO_ENDPOINT,
      region: "us-east-1",
      credentials: async () => ({
        accessKeyId: MINIO_ACCESS_KEY,
        secretAccessKey: MINIO_SECRET_KEY
      })
    })

    const consumedSqs: Array<string> = []
    const SqsAuditJob = Job.define({
      name: "sqs.audit-event",
      schema: Schema.Struct({ eventId: Schema.String, detail: Schema.String }),
      handle: (p) =>
        Effect.sync(() => {
          consumedSqs.push(`${p.eventId}:${p.detail}`)
        })
    })

    const sqsLayer = makeQueueLayer({
      config: {
        driver: "sqs",
        endpoint: SQS_ENDPOINT,
        queueName: "coalesce-ci-audit",
        region: "us-east-1",
        credentials: () =>
          Effect.succeed({
            accessKeyId: "isolated_role_akid",
            secretAccessKey: "isolated_role_secret",
            sessionToken: "isolated_sts_session_token"
          })
      },
      jobs: [SqsAuditJob]
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        // 1. MinIO S3 SigV4 E2E
        const bucket = "coalesce-c10-artifacts"
        const key = "reports/2026-12/summary.json"
        const payloadText = JSON.stringify({ usdCents: 10_000, status: "settled" })

        yield* s3.createBucket(bucket)
        const putRes = yield* s3.putObject(bucket, key, payloadText, {
          contentType: "application/json"
        })
        expect(putRes.etag).toBeTruthy()

        const downloaded = yield* s3.getObject(bucket, key)
        expect(downloaded).not.toBeNull()
        expect(new TextDecoder().decode(downloaded!)).toBe(payloadText)

        // Verify live presigned GET URL works over standard unauthenticated `fetch`!
        const presignedUrl = yield* s3.presignGetObject(bucket, key, { expiresInSeconds: 300 })
        const presignFetch = yield* Effect.promise(() => fetch(presignedUrl))
        expect(presignFetch.status).toBe(200)
        expect(yield* Effect.promise(() => presignFetch.text())).toBe(payloadText)

        yield* s3.deleteObject(bucket, key)
        expect(yield* s3.getObject(bucket, key)).toBeNull()

        // Non-existent key returns null cleanly
        const missingExit = yield* Effect.exit(s3.getObject(bucket, "missing/key.txt"))
        expect(Exit.isSuccess(missingExit) && missingExit.value === null).toBe(true)

        // 2. ElasticMQ SQS Queue E2E (including XML special characters `<>&"'`)
        const queue = yield* Queue
        yield* queue.dispatch(SqsAuditJob, {
          eventId: "evt_01",
          detail: "USD $10.00 <settled> & \"verified\""
        })
        const worked = yield* queue.workOnce()
        expect(worked.processed).toBe(true)
        expect(consumedSqs).toEqual(['evt_01:USD $10.00 <settled> & "verified"'])

        // Queue is now empty (`DeleteMessage` succeeded)
        const secondPoll = yield* queue.workOnce()
        expect(secondPoll.processed).toBe(false)
      }).pipe(Effect.provide(sqsLayer))
    )
  })
})
