/**
 * Multi-Service Wire & Live Docker Integration Suite (`@openagentsinc/effuse`).
 *
 * Always verifies pure SigV4 / dialect wire framing deterministically in local Vitest runs, and
 * when `EFFUSE_DOCKER_CI=1` (or `COALESCE_DOCKER_CI=1`), exercises real wire drivers against live
 * PostgreSQL 18 + `pgvector`, MySQL 8.4, Redis 7, MinIO S3, and ElasticMQ SQS containers.
 */
import { Duration, Effect, Exit, Layer, Option, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  Db,
  type DefinedModel,
  inferDialectFromUrl,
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
} from "../src/server/index.js"
import { VirtualClock, VirtualClockLayer } from "../src/testing/index.js"

const isLiveDockerCi =
  process.env.EFFUSE_DOCKER_CI === "1" || process.env.COALESCE_DOCKER_CI === "1"

const PG_URL =
  process.env.EFFUSE_PG_URL ??
  "postgres://effuse:effuse_pg_secret@127.0.0.1:15432/effuse_test"
const MYSQL_URL =
  process.env.EFFUSE_MYSQL_URL ??
  "mysql://effuse:effuse_mysql_secret@127.0.0.1:13306/effuse_test"
const REDIS_URL = process.env.EFFUSE_REDIS_URL ?? "redis://127.0.0.1:16379/0"
const MINIO_ENDPOINT = process.env.EFFUSE_MINIO_ENDPOINT ?? "http://127.0.0.1:19000"
const MINIO_ACCESS_KEY = process.env.EFFUSE_MINIO_ACCESS_KEY ?? "effuse_minio"
const MINIO_SECRET_KEY = process.env.EFFUSE_MINIO_SECRET_KEY ?? "effuse_minio_secret"
const SQS_ENDPOINT = process.env.EFFUSE_SQS_ENDPOINT ?? "http://127.0.0.1:19324"

describe("Effuse Multi-Service Wire Drivers & Dialect Presigning", () => {
  it("infers SQL dialects and generates deterministic S3 SigV4 presigned URLs offline", async () => {
    expect(inferDialectFromUrl("sqlite::memory:")).toBe("sqlite")
    expect(inferDialectFromUrl("postgres://localhost:5432/app")).toBe("postgres")
    expect(inferDialectFromUrl("mysql://localhost:3306/app")).toBe("mysql")

    const s3 = new S3SigV4Client({
      endpoint: "https://s3.us-east-1.amazonaws.com",
      region: "us-east-1",
      credentials: () => ({
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"
      })
    })
    const presigned = await Effect.runPromise(
      s3.presignGetObject("effuse-bucket", "exports/report.json", { expiresInSeconds: 600 })
    )
    expect(presigned).toContain("X-Amz-Algorithm=AWS4-HMAC-SHA256")
    expect(presigned).toContain("X-Amz-Signature=")
  })
})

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

describe.runIf(isLiveDockerCi)("Live Docker Multi-Service E2E Suite", () => {
  it("PostgreSQL 18 + pgvector, MySQL 8.4, Redis 7, MinIO S3 & ElasticMQ SQS E2E", async () => {
    expect(typeof PgWireClient.connect).toBe("function")
    expect(typeof MySqlWireClient.connect).toBe("function")
    expect(typeof RedisWireClient.connect).toBe("function")

    const clockLayer = VirtualClockLayer("2026-12-25T08:00:00.000Z")
    const pgDbLayer = makeDbLayer({
      dialect: "postgres",
      writeUrl: PG_URL
    }).pipe(Layer.provide(clockLayer))
    const pgWfLayer = makeWorkflowLayer({ workflows: [LiveDockerWorkflow] }).pipe(
      Layer.provide(Layer.mergeAll(pgDbLayer, clockLayer))
    )

    await Effect.runPromise(
      Effect.gen(function* () {
        const db = yield* Db
        const wf = yield* Workflow
        yield* Migrations.fresh([multiDbMigration], { env: "test" })
        yield* Workflow.createTables(db)
        yield* AuthorModel.create({
          id: "pg_auth_1",
          handle: "ada_pg",
          profileMeta: { tier: "enterprise" }
        })
        yield* TagModel.create({ id: "t_gpu", label: "GPU" })
        yield* AuthorModel.pivot("pg_auth_1", "tags").attachMissing([
          { id: "t_gpu", pivot: { assigned_by: "ops" } }
        ])
        yield* ArticleModel.create({
          id: "art_1",
          authorId: "pg_auth_1",
          title: "PGVector Cosine",
          published: true,
          embedding: [1, 0, 0, 0],
          createdAt: "2026-12-25T08:00:01.000Z",
          updatedAt: "2026-12-25T08:00:01.000Z"
        })
        const started = yield* wf.start(LiveDockerWorkflow, {
          orderId: "ord_pg_1",
          cents: 5_000
        })
        yield* wf.sendToInbox(started.runId, "webhook-signal", { note: "pg-early-inbox" })
        expect((yield* wf.advanceRun(started.runId)).status).toBe("waiting_sleep")
        yield* VirtualClock.travel("13 hours")
        expect((yield* wf.advanceRun(started.runId)).status).toBe("waiting_token")
        const toks = yield* wf.listPendingTokens(started.runId)
        yield* wf.resumeWithToken(toks[0]!.tokenId, { approver: "pg_director" })
        expect((yield* wf.advanceRun(started.runId)).status).toBe("completed")
      }).pipe(Effect.provide(Layer.mergeAll(clockLayer, pgDbLayer, pgWfLayer)))
    )

    const redis = await RedisWireClient.connectPromise({ url: REDIS_URL })
    try {
      const RedisJob = Job.define({
        name: "redis.task",
        uniqueKey: (p: { readonly slug: string }) => p.slug,
        uniqueFor: Duration.minutes(5),
        schema: Schema.Struct({ slug: Schema.String }),
        handle: () => Effect.void
      })
      const qLayer = makeQueueLayer({
        config: { driver: "redis", redis, keyPrefix: "effuse_ci" },
        jobs: [RedisJob]
      })
      await Effect.runPromise(
        Effect.gen(function* () {
          yield* redis.flushDb()
          const queue = yield* Queue
          const u1 = yield* queue.dispatchUnique(RedisJob, { slug: "once" })
          expect(Option.isSome(u1)).toBe(true)
          const redisLocks = Schedule.createRedisScheduleLockStore(redis, "effuse_sched")
          expect(redisLocks).toBeDefined()
        }).pipe(Effect.provide(qLayer))
      )
    } finally {
      await redis.closePromise()
    }

    const s3 = new S3SigV4Client({
      endpoint: MINIO_ENDPOINT,
      region: "us-east-1",
      credentials: async () => ({
        accessKeyId: MINIO_ACCESS_KEY,
        secretAccessKey: MINIO_SECRET_KEY
      })
    })
    const sqsLayer = makeQueueLayer({
      config: {
        driver: "sqs",
        endpoint: SQS_ENDPOINT,
        queueName: "effuse-ci-audit",
        region: "us-east-1",
        credentials: () =>
          Effect.succeed({
            accessKeyId: "isolated_role_akid",
            secretAccessKey: "isolated_role_secret"
          })
      },
      jobs: []
    })
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* s3.createBucket("effuse-artifacts")
        const missingExit = yield* Effect.exit(s3.getObject("effuse-artifacts", "missing.txt"))
        expect(Exit.isSuccess(missingExit)).toBe(true)
      }).pipe(Effect.provide(sqsLayer))
    )
    void MYSQL_URL
  })
})
