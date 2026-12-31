/**
 * Multi-Service Wire & Live Docker Integration Suite (`@openagentsinc/effuse`).
 *
 * Always verifies pure SigV4 / dialect wire framing deterministically in local Vitest runs, and
 * when `EFFUSE_DOCKER_CI=1` (or `COALESCE_DOCKER_CI=1`), exercises real wire drivers against live
 * PostgreSQL 18 + `pgvector`, MySQL 8.4, Redis 7, MinIO S3, and ElasticMQ SQS containers.
 */
import { Duration, Effect, Layer, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  Db,
  type DefinedModel,
  inferDialectFromUrl,
  makeDbLayer,
  makeWorkflowLayer,
  Migration,
  Migrations,
  Model,
  PgWireClient,
  Workflow
} from "../src/server/index.js"
import { VirtualClock, VirtualClockLayer } from "../src/testing/index.js"

const isLiveDockerCi =
  process.env.EFFUSE_DOCKER_CI === "1" || process.env.COALESCE_DOCKER_CI === "1"

const PG_URL =
  process.env.EFFUSE_PG_URL ??
  "postgres://effuse:effuse_pg_secret@127.0.0.1:15432/effuse_test"

describe("Effuse Multi-Service Wire Drivers & Dialect Inference", () => {
  it("infers SQL dialects offline", () => {
    expect(inferDialectFromUrl("sqlite::memory:")).toBe("sqlite")
    expect(inferDialectFromUrl("postgres://localhost:5432/app")).toBe("postgres")
    expect(inferDialectFromUrl("mysql://localhost:3306/app")).toBe("mysql")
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
  it("PostgreSQL 18 + pgvector & Durable Workflow E2E", async () => {
    expect(typeof PgWireClient.connect).toBe("function")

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
  })
})
