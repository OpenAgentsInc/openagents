/**
 * 5-Table Deterministic-Replay Durable Workflows (`#15086`).
 *
 * Canonical 5 SQL Tables (`createWorkflowTables`):
 *   1. `workflow_runs` (`id`, `workflow_name`, `status`, `input_json`, `output_json`, `error_json`,
 *      `attempt`, `lease_owner`, `lease_expires_at`, `created_at`, `updated_at`, `completed_at`)
 *   2. `workflow_steps` (`run_id`, `step_key`, `step_index`, `status`, `output_json`, `error_json`,
 *      `attempts`, `started_at`, `completed_at`, PRIMARY KEY `(run_id, step_key)`)
 *   3. `workflow_waits` (`id`, `run_id`, `step_key`, `wake_at`, `status`, `created_at`)
 *   4. `workflow_tokens` (`token_id`, `run_id`, `step_key`, `token_name`, `schema_id`, `status`,
 *      `payload_json`, `expires_at`, `consumed_at`)
 *   5. `workflow_inbox` (`id`, `run_id`, `inbox_name`, `message_json`, `consumed_by_step`,
 *      `created_at`, `consumed_at`)
 */
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto"
import { Clock, Context, Duration, Effect, Exit, Layer, Schema } from "effect"
import { Db, type DbError } from "./db.js"

export const WORKFLOW_TABLES = [
  "workflow_runs",
  "workflow_steps",
  "workflow_waits",
  "workflow_tokens",
  "workflow_inbox"
] as const

export type WorkflowRunStatus =
  | "pending"
  | "running"
  | "waiting_sleep"
  | "waiting_token"
  | "waiting_inbox"
  | "completed"
  | "failed"
  | "cancelled"

export class WorkflowError extends Schema.TaggedError<WorkflowError>()(
  "WorkflowError",
  {
    code: Schema.Literals([
      "unknown_workflow",
      "run_not_found",
      "validation_failed",
      "step_failed",
      "token_not_found",
      "token_expired",
      "signature_invalid",
      "cancelled",
      "db_error"
    ]),
    runId: Schema.optional(Schema.String),
    stepKey: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

class WorkflowSuspendSignal extends Schema.TaggedError<WorkflowSuspendSignal>()(
  "WorkflowSuspendSignal",
  {
    reason: Schema.Literals(["sleep", "token", "inbox", "cancelled"]),
    stepKey: Schema.String,
    wakeAt: Schema.optional(Schema.String),
    tokenId: Schema.optional(Schema.String)
  }
) {}

export interface WorkflowTokenHandle<T> {
  readonly tokenId: string
  readonly runId: string
  readonly stepKey: string
  readonly tokenName: string
  readonly schema: Schema.Codec<T, any, never, never>
  readonly signedResumeUrl: string
  readonly expiresAt: string | null
}

export interface WorkflowStepOptions {
  readonly retries?: number | undefined
  readonly backoff?: Duration.Input | undefined
}

export interface WorkflowRunContext {
  readonly runId: string
  readonly workflowName: string
  readonly step: <A, E = never>(
    stepKey: string,
    fn: () => Effect.Effect<A, E>,
    options?: WorkflowStepOptions | undefined
  ) => Effect.Effect<A, WorkflowError>
  readonly sleep: {
    (duration: Duration.Input): Effect.Effect<void, WorkflowError>
    (stepKey: string, duration: Duration.Input): Effect.Effect<void, WorkflowError>
  }
  readonly createToken: <S extends Schema.Codec<any, any, never, never>>(
    tokenName: string,
    options: {
      readonly schema: S
      readonly expiresIn?: Duration.Input | undefined
      readonly stepKey?: string | undefined
    }
  ) => Effect.Effect<WorkflowTokenHandle<Schema.Schema.Type<S>>, WorkflowError>
  readonly waitForToken: {
    <T>(handle: WorkflowTokenHandle<T>): Effect.Effect<T, WorkflowError>
    <S extends Schema.Codec<any, any, never, never>>(
      tokenName: string,
      schema: S,
      options?: { readonly expiresIn?: Duration.Input | undefined; readonly stepKey?: string | undefined }
    ): Effect.Effect<Schema.Schema.Type<S>, WorkflowError>
  }
  readonly receive: <S extends Schema.Codec<any, any, never, never> = Schema.Codec<unknown, any, never, never>>(
    inboxName: string,
    options?: { readonly schema?: S | undefined; readonly stepKey?: string | undefined }
  ) => Effect.Effect<Schema.Schema.Type<S>, WorkflowError>
  readonly receiveOptional: <S extends Schema.Codec<any, any, never, never> = Schema.Codec<unknown, any, never, never>>(
    inboxName: string,
    options?: { readonly schema?: S | undefined; readonly stepKey?: string | undefined }
  ) => Effect.Effect<Schema.Schema.Type<S> | undefined, WorkflowError>
}

export interface WorkflowDefinition<Input = any, Output = any> {
  readonly name: string
  readonly input: Schema.Codec<Input, any, never, never>
  readonly output: Schema.Codec<Output, any, never, never>
  readonly run: (
    ctx: WorkflowRunContext,
    input: Input
  ) => Effect.Effect<Output, WorkflowError>
}

export const WorkflowDef = {
  define<
    IS extends Schema.Codec<any, any, never, never>,
    OS extends Schema.Codec<any, any, never, never>
  >(options: {
    readonly name: string
    readonly input: IS
    readonly output: OS
    readonly run: (
      ctx: WorkflowRunContext,
      input: Schema.Schema.Type<IS>
    ) => Effect.Effect<Schema.Schema.Type<OS>, WorkflowError>
  }): WorkflowDefinition<Schema.Schema.Type<IS>, Schema.Schema.Type<OS>> {
    return options
  }
} as const

export interface WorkflowRunSnapshot<Output = unknown> {
  readonly id: string
  readonly workflowName: string
  readonly status: WorkflowRunStatus
  readonly attempt: number
  readonly input: unknown
  readonly output: Output | null
  readonly error: unknown
  readonly leaseOwner: string | null
  readonly leaseExpiresAt: string | null
  readonly createdAt: string
  readonly updatedAt: string
  readonly completedAt: string | null
}

export interface WorkflowAdvanceResult {
  readonly runId: string | null
  readonly status: WorkflowRunStatus | "idle"
  readonly activeWorkersAfter: number
}

export interface ResumeTokenResult {
  readonly resumed: boolean
  readonly alreadyConsumed: boolean
  readonly runId: string
  readonly tokenId: string
}

export interface WorkflowApi {
  readonly register: (workflow: WorkflowDefinition<any, any>) => void
  readonly start: <Input, Output>(
    workflow: WorkflowDefinition<Input, Output>,
    input: Input,
    options?: { readonly runId?: string | undefined }
  ) => Effect.Effect<{ readonly runId: string }, WorkflowError>
  readonly advanceRun: (
    runId: string,
    options?: { readonly workerId?: string | undefined; readonly leaseMs?: number | undefined }
  ) => Effect.Effect<WorkflowAdvanceResult, WorkflowError>
  readonly advanceNext: (options?: {
    readonly workerId?: string | undefined
    readonly leaseMs?: number | undefined
  }) => Effect.Effect<WorkflowAdvanceResult, WorkflowError>
  readonly advanceAllReady: (options?: {
    readonly maxIterations?: number | undefined
  }) => Effect.Effect<number, WorkflowError>
  readonly getRun: <Output = unknown>(
    runId: string
  ) => Effect.Effect<WorkflowRunSnapshot<Output>, WorkflowError>
  readonly listPendingTokens: (
    runId: string
  ) => Effect.Effect<
    ReadonlyArray<{
      readonly tokenId: string
      readonly tokenName: string
      readonly stepKey: string
      readonly status: string
      readonly signedResumeUrl: string
    }>,
    WorkflowError
  >
  readonly resumeWithToken: (
    tokenId: string,
    payload: unknown
  ) => Effect.Effect<ResumeTokenResult, WorkflowError>
  readonly completeToken: <S extends Schema.Codec<any, any, never, never>>(
    tokenId: string,
    schema: S,
    payload: Schema.Schema.Type<S>
  ) => Effect.Effect<ResumeTokenResult, WorkflowError>
  readonly sendToInbox: (
    runId: string,
    inboxName: string,
    payload: unknown
  ) => Effect.Effect<{ readonly messageId: string }, WorkflowError>
  readonly sendInbox: (
    runId: string,
    inboxName: string,
    payload: unknown
  ) => Effect.Effect<{ readonly messageId: string }, WorkflowError>
  readonly cancel: (runId: string) => Effect.Effect<{ readonly cancelled: boolean }, WorkflowError>
  readonly pruneExpiredTokens: (options?: {
    readonly olderThan?: Duration.Input | undefined
  }) => Effect.Effect<number, WorkflowError>
  readonly activeWorkerCount: () => number
  readonly createSignedResumeUrl: (params: {
    readonly tokenId: string
    readonly expiresAtMs: number
    readonly baseUrl?: string | undefined
  }) => string
  readonly verifySignedResumeUrl: (
    url: string,
    nowMs?: number | undefined
  ) => Effect.Effect<{ readonly tokenId: string; readonly expiresAtMs: number }, WorkflowError>
}

export class WorkflowService extends Context.Service<WorkflowService, WorkflowApi>()(
  "@openagentsinc/coalesce/server/Workflow"
) {}

/**
 * Dual-role `Workflow` export: serves as the `Context.Service` tag (`yield* Workflow`)
 * AND exposes static authoring/URL helpers (`Workflow.define`, `Workflow.createSignedResumeUrl`,
 * `Workflow.verifySignedResumeUrl`, `Workflow.createTables`).
 */
export const Workflow = Object.assign(WorkflowService, {
  define: WorkflowDef.define,
  createTables: createWorkflowTables,
  createSignedResumeUrl,
  verifySignedResumeUrl
})

export function createSignedResumeUrl(params: {
  readonly baseUrl: string
  readonly tokenId: string
  readonly expiresAtMs: number
  readonly secret: string
}): string {
  const sig = createHmac("sha256", params.secret)
    .update(`${params.tokenId}:${params.expiresAtMs}`, "utf8")
    .digest("hex")
  const u = new URL(params.baseUrl)
  u.searchParams.set("token", params.tokenId)
  u.searchParams.set("expires", String(params.expiresAtMs))
  u.searchParams.set("sig", sig)
  return u.toString()
}

export function verifySignedResumeUrl(params: {
  readonly url: string
  readonly secret: string
  readonly nowMs?: number | undefined
}): Effect.Effect<{ readonly tokenId: string; readonly expiresAtMs: number }, WorkflowError> {
  return Effect.gen(function* () {
    let parsed: URL
    try {
      parsed = new URL(params.url)
    } catch (cause) {
      return yield* new WorkflowError({
        code: "signature_invalid",
        message: "Malformed workflow resume URL.",
        cause
      })
    }
    const tokenId = parsed.searchParams.get("token") ?? ""
    const expiresRaw = parsed.searchParams.get("expires") ?? ""
    const sig = parsed.searchParams.get("sig") ?? ""
    const expiresAtMs = Number(expiresRaw)

    if (!tokenId || !Number.isFinite(expiresAtMs) || sig.length !== 64) {
      return yield* new WorkflowError({
        code: "signature_invalid",
        message: "Missing or malformed workflow resume signature parameters."
      })
    }

    const expectedSig = createHmac("sha256", params.secret)
      .update(`${tokenId}:${expiresAtMs}`, "utf8")
      .digest("hex")

    const gotBuf = Buffer.from(sig, "utf8")
    const wantBuf = Buffer.from(expectedSig, "utf8")
    if (gotBuf.length !== wantBuf.length || !timingSafeEqual(gotBuf, wantBuf)) {
      return yield* new WorkflowError({
        code: "signature_invalid",
        message: "Workflow resume URL HMAC verification failed."
      })
    }

    const checkNow = params.nowMs ?? (yield* Clock.currentTimeMillis)
    if (checkNow > expiresAtMs) {
      return yield* new WorkflowError({
        code: "token_expired",
        message: `Signed workflow resume URL expired at ${new Date(expiresAtMs).toISOString()}.`
      })
    }

    return { tokenId, expiresAtMs }
  })
}

/**
 * Creates the canonical 5 durable workflow SQL tables across SQLite, PostgreSQL, and MySQL.
 */
export function createWorkflowTables(db: Db["Service"]): Effect.Effect<void, DbError> {
  const q = db.quoteIdent
  const suffix = db.dialect === "mysql" ? " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4" : ""

  return Effect.gen(function* () {
    // 1. workflow_runs
    yield* db.exec(
      `CREATE TABLE IF NOT EXISTS ${q("workflow_runs")} (
        ${q("id")} VARCHAR(191) PRIMARY KEY,
        ${q("workflow_name")} VARCHAR(191) NOT NULL,
        ${q("status")} VARCHAR(32) NOT NULL,
        ${q("input_json")} TEXT NOT NULL,
        ${q("output_json")} TEXT,
        ${q("error_json")} TEXT,
        ${q("attempt")} INTEGER NOT NULL DEFAULT 0,
        ${q("lease_owner")} VARCHAR(191),
        ${q("lease_expires_at")} VARCHAR(64),
        ${q("created_at")} VARCHAR(64) NOT NULL,
        ${q("updated_at")} VARCHAR(64) NOT NULL,
        ${q("completed_at")} VARCHAR(64)
      )${suffix}`,
      [],
      { role: "write" }
    )

    // 2. workflow_steps
    yield* db.exec(
      `CREATE TABLE IF NOT EXISTS ${q("workflow_steps")} (
        ${q("run_id")} VARCHAR(191) NOT NULL,
        ${q("step_key")} VARCHAR(191) NOT NULL,
        ${q("step_index")} INTEGER NOT NULL,
        ${q("status")} VARCHAR(32) NOT NULL,
        ${q("output_json")} TEXT,
        ${q("error_json")} TEXT,
        ${q("attempts")} INTEGER NOT NULL DEFAULT 1,
        ${q("started_at")} VARCHAR(64) NOT NULL,
        ${q("completed_at")} VARCHAR(64),
        PRIMARY KEY (${q("run_id")}, ${q("step_key")})
      )${suffix}`,
      [],
      { role: "write" }
    )

    // 3. workflow_waits
    yield* db.exec(
      `CREATE TABLE IF NOT EXISTS ${q("workflow_waits")} (
        ${q("id")} VARCHAR(191) PRIMARY KEY,
        ${q("run_id")} VARCHAR(191) NOT NULL,
        ${q("step_key")} VARCHAR(191) NOT NULL,
        ${q("wake_at")} VARCHAR(64) NOT NULL,
        ${q("status")} VARCHAR(32) NOT NULL,
        ${q("created_at")} VARCHAR(64) NOT NULL
      )${suffix}`,
      [],
      { role: "write" }
    )

    // 4. workflow_tokens
    yield* db.exec(
      `CREATE TABLE IF NOT EXISTS ${q("workflow_tokens")} (
        ${q("token_id")} VARCHAR(191) PRIMARY KEY,
        ${q("run_id")} VARCHAR(191) NOT NULL,
        ${q("step_key")} VARCHAR(191) NOT NULL,
        ${q("token_name")} VARCHAR(191) NOT NULL,
        ${q("schema_id")} VARCHAR(191) NOT NULL,
        ${q("status")} VARCHAR(32) NOT NULL,
        ${q("payload_json")} TEXT,
        ${q("expires_at")} VARCHAR(64),
        ${q("consumed_at")} VARCHAR(64)
      )${suffix}`,
      [],
      { role: "write" }
    )

    // 5. workflow_inbox
    yield* db.exec(
      `CREATE TABLE IF NOT EXISTS ${q("workflow_inbox")} (
        ${q("id")} VARCHAR(191) PRIMARY KEY,
        ${q("run_id")} VARCHAR(191) NOT NULL,
        ${q("inbox_name")} VARCHAR(191) NOT NULL,
        ${q("message_json")} TEXT NOT NULL,
        ${q("consumed_by_step")} VARCHAR(191),
        ${q("created_at")} VARCHAR(64) NOT NULL,
        ${q("consumed_at")} VARCHAR(64)
      )${suffix}`,
      [],
      { role: "write" }
    )
  })
}

export interface MakeWorkflowLayerOptions {
  readonly workflows?: ReadonlyArray<WorkflowDefinition<any, any>> | undefined
  readonly signingSecret?: string | undefined
  readonly callbackBaseUrl?: string | undefined
  readonly autoCreateTables?: boolean | undefined
  /**
   * Strictly harness-only fault hook used by `packages/coalesce/tests/durableWorkflow.tear.ts`
   * when `--plant-bug` (`ctx.bug === "replay_reexecutes_completed_step"`) is active.
   */
  readonly unsafeSkipStepMemoizationForBugTest?: boolean | undefined
}

function mapDbErr(err: DbError, runId?: string | undefined): WorkflowError {
  return new WorkflowError({
    code: "db_error",
    ...(runId !== undefined ? { runId } : {}),
    message: err.message,
    cause: err
  })
}

export function makeWorkflowService(
  options: MakeWorkflowLayerOptions = {}
): Effect.Effect<WorkflowApi, WorkflowError, Db> {
  return Effect.gen(function* () {
    const db = yield* Db
    const q = db.quoteIdent
    const signingSecret = options.signingSecret ?? "coalesce-workflow-hmac-v1-default-secret"
    const callbackBaseUrl = options.callbackBaseUrl ?? "https://app.openagents.local/api/workflows/resume"
    const skipMemoForBug = options.unsafeSkipStepMemoizationForBugTest === true

    if (options.autoCreateTables !== false) {
      yield* createWorkflowTables(db).pipe(Effect.mapError((e) => mapDbErr(e)))
    }

    const registry = new Map<string, WorkflowDefinition<any, any>>()
    for (const wf of options.workflows ?? []) {
      registry.set(wf.name, wf)
    }

    let activeWorkers = 0
    let deterministicSeq = 0
    const nextDeterministicId = (prefix: string, runId: string, stepIndex: number): string => {
      deterministicSeq += 1
      return `${prefix}_${runId}_${stepIndex}_${deterministicSeq}`
    }

    const ensureRunNotCancelled = (
      runId: string,
      stepKey: string
    ): Effect.Effect<void, WorkflowError | WorkflowSuspendSignal> =>
      Effect.gen(function* () {
        const rows = yield* db
          .query<{ readonly status: string }>(
            `SELECT ${q("status")} FROM ${q("workflow_runs")} WHERE ${q("id")} = ?`,
            [runId],
            { role: "write" }
          )
          .pipe(Effect.mapError((e) => mapDbErr(e, runId)))
        if (rows[0]?.status === "cancelled") {
          return yield* new WorkflowSuspendSignal({
            reason: "cancelled",
            stepKey
          })
        }
      })

    const upsertCompletedStep = (params: {
      readonly runId: string
      readonly stepKey: string
      readonly stepIndex: number
      readonly outputJson: string
      readonly attempts: number
      readonly startedAt: string
      readonly completedAt: string
    }): Effect.Effect<void, WorkflowError> => {
      const tbl = q("workflow_steps")
      const sql =
        db.dialect === "mysql"
          ? `INSERT INTO ${tbl} (${q("run_id")}, ${q("step_key")}, ${q("step_index")}, ${q("status")}, ${q("output_json")}, ${q("error_json")}, ${q("attempts")}, ${q("started_at")}, ${q("completed_at")}) VALUES (?, ?, ?, 'completed', ?, NULL, ?, ?, ?) ON DUPLICATE KEY UPDATE ${q("status")} = 'completed', ${q("output_json")} = VALUES(${q("output_json")}), ${q("attempts")} = VALUES(${q("attempts")}), ${q("completed_at")} = VALUES(${q("completed_at")})`
          : `INSERT INTO ${tbl} (${q("run_id")}, ${q("step_key")}, ${q("step_index")}, ${q("status")}, ${q("output_json")}, ${q("error_json")}, ${q("attempts")}, ${q("started_at")}, ${q("completed_at")}) VALUES (?, ?, ?, 'completed', ?, NULL, ?, ?, ?) ON CONFLICT (${q("run_id")}, ${q("step_key")}) DO UPDATE SET ${q("status")} = 'completed', ${q("output_json")} = EXCLUDED.${q("output_json")}, ${q("attempts")} = EXCLUDED.${q("attempts")}, ${q("completed_at")} = EXCLUDED.${q("completed_at")}`

      return Effect.asVoid(
        db
          .exec(
            sql,
            [
              params.runId,
              params.stepKey,
              params.stepIndex,
              params.outputJson,
              params.attempts,
              params.startedAt,
              params.completedAt
            ],
            { role: "write" }
          )
          .pipe(Effect.mapError((e) => mapDbErr(e, params.runId)))
      )
    }

    const executeRunBody = (
      runId: string,
      wf: WorkflowDefinition<any, any>,
      inputValue: unknown
    ): Effect.Effect<WorkflowAdvanceResult, WorkflowError> =>
      Effect.gen(function* () {
        let stepCounter = 0

        const readCompletedStepJson = (
          stepKey: string
        ): Effect.Effect<string | null, WorkflowError> =>
          Effect.gen(function* () {
            const rows = yield* db
              .query<{ readonly status: string; readonly output_json: string | null }>(
                `SELECT ${q("status")}, ${q("output_json")} FROM ${q("workflow_steps")} WHERE ${q("run_id")} = ? AND ${q("step_key")} = ?`,
                [runId, stepKey],
                { role: "write" }
              )
              .pipe(Effect.mapError((e) => mapDbErr(e, runId)))
            const found = rows[0]
            if (found && found.status === "completed" && found.output_json !== null) {
              return found.output_json
            }
            return null
          })

        const ensureTokenRecord = <S extends Schema.Codec<any, any, never, never>>(
          tokenName: string,
          stepKey: string,
          schema: S,
          expiresIn?: Duration.Input | undefined
        ): Effect.Effect<WorkflowTokenHandle<Schema.Schema.Type<S>>, WorkflowError> =>
          Effect.gen(function* () {
            const existingRows = yield* db
              .query<{
                readonly token_id: string
                readonly expires_at: string | null
              }>(
                `SELECT ${q("token_id")}, ${q("expires_at")} FROM ${q("workflow_tokens")} WHERE ${q("run_id")} = ? AND ${q("step_key")} = ?`,
                [runId, stepKey],
                { role: "write" }
              )
              .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

            const nowMs = yield* Clock.currentTimeMillis
            const defaultExpiresMs =
              expiresIn !== undefined
                ? nowMs + Math.max(1, Math.trunc(Duration.toMillis(Duration.fromInputUnsafe(expiresIn))))
                : nowMs + 7 * 86_400_000

            if (existingRows[0]) {
              const tokenId = existingRows[0].token_id
              const expIso = existingRows[0].expires_at
              const expMs = expIso ? new Date(expIso).getTime() : defaultExpiresMs
              return {
                tokenId,
                runId,
                stepKey,
                tokenName,
                schema,
                signedResumeUrl: createSignedResumeUrl({
                  baseUrl: callbackBaseUrl,
                  tokenId,
                  expiresAtMs: expMs,
                  secret: signingSecret
                }),
                expiresAt: expIso
              }
            }

            const tokenId = `wftok_${runId}_${stepKey.replace(/[^a-zA-Z0-9_-]/g, "_")}`
            const expiresAtIso =
              expiresIn !== undefined ? new Date(defaultExpiresMs).toISOString() : null
            const schemaId = tokenName

            const insertSql =
              db.dialect === "mysql"
                ? `INSERT IGNORE INTO ${q("workflow_tokens")} (${q("token_id")}, ${q("run_id")}, ${q("step_key")}, ${q("token_name")}, ${q("schema_id")}, ${q("status")}, ${q("payload_json")}, ${q("expires_at")}, ${q("consumed_at")}) VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)`
                : `INSERT INTO ${q("workflow_tokens")} (${q("token_id")}, ${q("run_id")}, ${q("step_key")}, ${q("token_name")}, ${q("schema_id")}, ${q("status")}, ${q("payload_json")}, ${q("expires_at")}, ${q("consumed_at")}) VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, NULL) ON CONFLICT (${q("token_id")}) DO NOTHING`

            yield* db
              .exec(insertSql, [tokenId, runId, stepKey, tokenName, schemaId, expiresAtIso], {
                role: "write"
              })
              .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

            return {
              tokenId,
              runId,
              stepKey,
              tokenName,
              schema,
              signedResumeUrl: createSignedResumeUrl({
                baseUrl: callbackBaseUrl,
                tokenId,
                expiresAtMs: defaultExpiresMs,
                secret: signingSecret
              }),
              expiresAt: expiresAtIso
            }
          })

        const ctx: WorkflowRunContext = {
          runId,
          workflowName: wf.name,

          step: <A, E = never>(
            stepKey: string,
            fn: () => Effect.Effect<A, E>,
            stepOpts?: WorkflowStepOptions | undefined
          ): Effect.Effect<A, WorkflowError> =>
            Effect.gen(function* () {
              const idx = stepCounter++
              yield* ensureRunNotCancelled(runId, stepKey)
              yield* Effect.yieldNow

              if (!skipMemoForBug) {
                const cached = yield* readCompletedStepJson(stepKey)
                if (cached !== null) {
                  return JSON.parse(cached) as A
                }
              }

              const maxTries = Math.max(1, (stepOpts?.retries ?? 0) + 1)
              const backoffMs =
                stepOpts?.backoff !== undefined
                  ? Math.max(0, Math.trunc(Duration.toMillis(Duration.fromInputUnsafe(stepOpts.backoff))))
                  : 50
              const startedIso = new Date(yield* Clock.currentTimeMillis).toISOString()

              let attempt = 0
              while (true) {
                attempt += 1
                yield* ensureRunNotCancelled(runId, stepKey)
                const stepExit = yield* Effect.exit(fn())
                if (Exit.isSuccess(stepExit)) {
                  const completedIso = new Date(yield* Clock.currentTimeMillis).toISOString()
                  const outputJson = JSON.stringify(
                    stepExit.value === undefined ? null : stepExit.value
                  )
                  yield* upsertCompletedStep({
                    runId,
                    stepKey,
                    stepIndex: idx,
                    outputJson,
                    attempts: attempt,
                    startedAt: startedIso,
                    completedAt: completedIso
                  })
                  return stepExit.value
                }

                const errOpt = Exit.findErrorOption(stepExit)
                const causeVal = errOpt._tag === "Some" ? errOpt.value : stepExit.cause
                if (attempt >= maxTries) {
                  const failIso = new Date(yield* Clock.currentTimeMillis).toISOString()
                  const errJson = JSON.stringify({
                    message: causeVal instanceof Error ? causeVal.message : String(causeVal)
                  })
                  const failSql =
                    db.dialect === "mysql"
                      ? `INSERT INTO ${q("workflow_steps")} (${q("run_id")}, ${q("step_key")}, ${q("step_index")}, ${q("status")}, ${q("output_json")}, ${q("error_json")}, ${q("attempts")}, ${q("started_at")}, ${q("completed_at")}) VALUES (?, ?, ?, 'failed', NULL, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE ${q("status")} = 'failed', ${q("error_json")} = VALUES(${q("error_json")}), ${q("attempts")} = VALUES(${q("attempts")})`
                      : `INSERT INTO ${q("workflow_steps")} (${q("run_id")}, ${q("step_key")}, ${q("step_index")}, ${q("status")}, ${q("output_json")}, ${q("error_json")}, ${q("attempts")}, ${q("started_at")}, ${q("completed_at")}) VALUES (?, ?, ?, 'failed', NULL, ?, ?, ?, ?) ON CONFLICT (${q("run_id")}, ${q("step_key")}) DO UPDATE SET ${q("status")} = 'failed', ${q("error_json")} = EXCLUDED.${q("error_json")}, ${q("attempts")} = EXCLUDED.${q("attempts")}`
                  yield* Effect.ignore(
                    db.exec(failSql, [runId, stepKey, idx, errJson, attempt, startedIso, failIso], {
                      role: "write"
                    })
                  )
                  return yield* new WorkflowError({
                    code: "step_failed",
                    runId,
                    stepKey,
                    message: `Step "${stepKey}" failed after ${attempt} attempt(s): ${String(causeVal)}`,
                    cause: causeVal
                  })
                }

                if (backoffMs > 0) {
                  yield* Clock.clockWith((clock) => clock.sleep(Duration.millis(backoffMs)))
                }
              }
            }) as unknown as Effect.Effect<A, WorkflowError>,

          sleep: ((
            arg1: string | Duration.Input,
            arg2?: Duration.Input | undefined
          ): Effect.Effect<void, WorkflowError> =>
            Effect.gen(function* () {
              const idx = stepCounter++
              const hasExplicitKey = arg2 !== undefined
              const stepKey = hasExplicitKey ? (arg1 as string) : `__sleep_${idx}`
              const durationInput = (hasExplicitKey ? arg2 : arg1) as Duration.Input

              yield* ensureRunNotCancelled(runId, stepKey)
              const cached = yield* readCompletedStepJson(stepKey)
              if (cached !== null) {
                return
              }

              const nowMs = yield* Clock.currentTimeMillis
              const nowIso = new Date(nowMs).toISOString()

              const waitRows = yield* db
                .query<{
                  readonly id: string
                  readonly wake_at: string
                  readonly status: string
                }>(
                  `SELECT ${q("id")}, ${q("wake_at")}, ${q("status")} FROM ${q("workflow_waits")} WHERE ${q("run_id")} = ? AND ${q("step_key")} = ? LIMIT 1`,
                  [runId, stepKey],
                  { role: "write" }
                )
                .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

              const existingWait = waitRows[0]
              if (!existingWait) {
                const sleepMs = Math.max(
                  0,
                  Math.trunc(Duration.toMillis(Duration.fromInputUnsafe(durationInput)))
                )
                const wakeAtIso = new Date(nowMs + sleepMs).toISOString()
                const waitId = nextDeterministicId("wfwait", runId, idx)
                yield* db
                  .exec(
                    `INSERT INTO ${q("workflow_waits")} (${q("id")}, ${q("run_id")}, ${q("step_key")}, ${q("wake_at")}, ${q("status")}, ${q("created_at")}) VALUES (?, ?, ?, ?, 'waiting', ?)`,
                    [waitId, runId, stepKey, wakeAtIso, nowIso],
                    { role: "write" }
                  )
                  .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

                if (sleepMs > 0) {
                  return yield* new WorkflowSuspendSignal({
                    reason: "sleep",
                    stepKey,
                    wakeAt: wakeAtIso
                  })
                }
              } else if (nowIso < existingWait.wake_at) {
                return yield* new WorkflowSuspendSignal({
                  reason: "sleep",
                  stepKey,
                  wakeAt: existingWait.wake_at
                })
              }

              yield* db
                .exec(
                  `UPDATE ${q("workflow_waits")} SET ${q("status")} = 'woken' WHERE ${q("run_id")} = ? AND ${q("step_key")} = ?`,
                  [runId, stepKey],
                  { role: "write" }
                )
                .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

              yield* upsertCompletedStep({
                runId,
                stepKey,
                stepIndex: idx,
                outputJson: "null",
                attempts: 1,
                startedAt: nowIso,
                completedAt: nowIso
              })
            }) as unknown as Effect.Effect<void, WorkflowError>) as WorkflowRunContext["sleep"],

          createToken: (tokenName, tokenOpts) => {
            const stepKey = tokenOpts.stepKey ?? `__token_${tokenName}`
            return ensureTokenRecord(tokenName, stepKey, tokenOpts.schema, tokenOpts.expiresIn)
          },

          waitForToken: ((
            handleOrName: WorkflowTokenHandle<any> | string,
            maybeSchema?: Schema.Codec<any, any, never, never> | undefined,
            maybeOpts?: {
              readonly expiresIn?: Duration.Input | undefined
              readonly stepKey?: string | undefined
            }
          ): Effect.Effect<any, WorkflowError> =>
            Effect.gen(function* () {
              const idx = stepCounter++
              const handle: WorkflowTokenHandle<any> =
                typeof handleOrName === "string"
                  ? yield* ensureTokenRecord(
                      handleOrName,
                      maybeOpts?.stepKey ?? `__token_${handleOrName}`,
                      maybeSchema!,
                      maybeOpts?.expiresIn
                    )
                  : handleOrName

              yield* ensureRunNotCancelled(runId, handle.stepKey)
              const cached = yield* readCompletedStepJson(handle.stepKey)
              if (cached !== null) {
                return yield* Schema.decodeUnknownEffect(handle.schema)(JSON.parse(cached)).pipe(
                  Effect.mapError(
                    (cause) =>
                      new WorkflowError({
                        code: "validation_failed",
                        runId,
                        stepKey: handle.stepKey,
                        message: `Cached token decode failed: ${String(cause)}`,
                        cause
                      })
                  )
                )
              }

              const tokRows = yield* db
                .query<{
                  readonly status: string
                  readonly payload_json: string | null
                  readonly expires_at: string | null
                }>(
                  `SELECT ${q("status")}, ${q("payload_json")}, ${q("expires_at")} FROM ${q("workflow_tokens")} WHERE ${q("token_id")} = ?`,
                  [handle.tokenId],
                  { role: "write" }
                )
                .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

              const tok = tokRows[0]
              if (!tok) {
                return yield* new WorkflowError({
                  code: "token_not_found",
                  runId,
                  stepKey: handle.stepKey,
                  message: `Workflow token "${handle.tokenId}" not found.`
                })
              }

              const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
              if (tok.status === "resumed" && tok.payload_json !== null) {
                const decoded = yield* Schema.decodeUnknownEffect(handle.schema)(
                  JSON.parse(tok.payload_json)
                ).pipe(
                  Effect.mapError(
                    (cause) =>
                      new WorkflowError({
                        code: "validation_failed",
                        runId,
                        stepKey: handle.stepKey,
                        message: `Workflow token "${handle.tokenName}" payload failed schema validation: ${String(cause)}`,
                        cause
                      })
                  )
                )

                yield* db
                  .exec(
                    `UPDATE ${q("workflow_tokens")} SET ${q("consumed_at")} = ? WHERE ${q("token_id")} = ? AND ${q("consumed_at")} IS NULL`,
                    [nowIso, handle.tokenId],
                    { role: "write" }
                  )
                  .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

                yield* upsertCompletedStep({
                  runId,
                  stepKey: handle.stepKey,
                  stepIndex: idx,
                  outputJson: JSON.stringify(decoded),
                  attempts: 1,
                  startedAt: nowIso,
                  completedAt: nowIso
                })
                return decoded
              }

              if (tok.expires_at !== null && nowIso >= tok.expires_at) {
                yield* db
                  .exec(
                    `UPDATE ${q("workflow_tokens")} SET ${q("status")} = 'expired' WHERE ${q("token_id")} = ?`,
                    [handle.tokenId],
                    { role: "write" }
                  )
                  .pipe(Effect.mapError((e) => mapDbErr(e, runId)))
                return yield* new WorkflowError({
                  code: "token_expired",
                  runId,
                  stepKey: handle.stepKey,
                  message: `Workflow token "${handle.tokenName}" expired at ${tok.expires_at}.`
                })
              }

              return yield* new WorkflowSuspendSignal({
                reason: "token",
                stepKey: handle.stepKey,
                tokenId: handle.tokenId
              })
            }) as unknown as Effect.Effect<any, WorkflowError>) as WorkflowRunContext["waitForToken"],

          receive: (inboxName, recvOpts) =>
            Effect.gen(function* () {
              const idx = stepCounter++
              const stepKey = recvOpts?.stepKey ?? `__inbox_${inboxName}_${idx}`
              yield* ensureRunNotCancelled(runId, stepKey)

              const cached = yield* readCompletedStepJson(stepKey)
              if (cached !== null) {
                const parsed = JSON.parse(cached)
                if (recvOpts?.schema) {
                  return yield* Schema.decodeUnknownEffect(recvOpts.schema)(parsed).pipe(
                    Effect.mapError(
                      (cause) =>
                        new WorkflowError({
                          code: "validation_failed",
                          runId,
                          stepKey,
                          message: `Inbox message decode failed: ${String(cause)}`,
                          cause
                        })
                    )
                  )
                }
                return parsed
              }

              const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
              const claimedJson = yield* db
                .transaction(
                  Effect.gen(function* () {
                    const msgRows = yield* db.query<{
                      readonly id: string
                      readonly message_json: string
                    }>(
                      `SELECT ${q("id")}, ${q("message_json")} FROM ${q("workflow_inbox")} WHERE ${q("run_id")} = ? AND ${q("inbox_name")} = ? AND ${q("consumed_by_step")} IS NULL ORDER BY ${q("created_at")} ASC, ${q("id")} ASC LIMIT 1`,
                      [runId, inboxName],
                      { role: "write" }
                    )
                    const msg = msgRows[0]
                    if (!msg) return null
                    const upd = yield* db.exec(
                      `UPDATE ${q("workflow_inbox")} SET ${q("consumed_by_step")} = ?, ${q("consumed_at")} = ? WHERE ${q("id")} = ? AND ${q("consumed_by_step")} IS NULL`,
                      [stepKey, nowIso, msg.id],
                      { role: "write" }
                    )
                    if (upd.rowCount === 0) return null
                    return msg.message_json
                  })
                )
                .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

              if (claimedJson === null) {
                return yield* new WorkflowSuspendSignal({
                  reason: "inbox",
                  stepKey
                })
              }

              yield* upsertCompletedStep({
                runId,
                stepKey,
                stepIndex: idx,
                outputJson: claimedJson,
                attempts: 1,
                startedAt: nowIso,
                completedAt: nowIso
              })

              const parsed = JSON.parse(claimedJson)
              if (recvOpts?.schema) {
                return yield* Schema.decodeUnknownEffect(recvOpts.schema)(parsed).pipe(
                  Effect.mapError(
                    (cause) =>
                      new WorkflowError({
                        code: "validation_failed",
                        runId,
                        stepKey,
                        message: `Inbox message schema validation failed: ${String(cause)}`,
                        cause
                      })
                  )
                )
              }
              return parsed
            }) as unknown as Effect.Effect<any, WorkflowError>,

          receiveOptional: (inboxName, recvOpts) =>
            Effect.gen(function* () {
              const idx = stepCounter++
              const stepKey = recvOpts?.stepKey ?? `__inbox_opt_${inboxName}_${idx}`
              yield* ensureRunNotCancelled(runId, stepKey)

              const cached = yield* readCompletedStepJson(stepKey)
              if (cached !== null) {
                const parsed = JSON.parse(cached)
                if (parsed === null) return undefined
                if (recvOpts?.schema) {
                  return yield* Schema.decodeUnknownEffect(recvOpts.schema)(parsed).pipe(
                    Effect.mapError(
                      (cause) =>
                        new WorkflowError({
                          code: "validation_failed",
                          runId,
                          stepKey,
                          message: `Optional inbox decode failed: ${String(cause)}`,
                          cause
                        })
                    )
                  )
                }
                return parsed
              }

              const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
              const claimedJson = yield* db
                .transaction(
                  Effect.gen(function* () {
                    const msgRows = yield* db.query<{
                      readonly id: string
                      readonly message_json: string
                    }>(
                      `SELECT ${q("id")}, ${q("message_json")} FROM ${q("workflow_inbox")} WHERE ${q("run_id")} = ? AND ${q("inbox_name")} = ? AND ${q("consumed_by_step")} IS NULL ORDER BY ${q("created_at")} ASC, ${q("id")} ASC LIMIT 1`,
                      [runId, inboxName],
                      { role: "write" }
                    )
                    const msg = msgRows[0]
                    if (!msg) return null
                    const upd = yield* db.exec(
                      `UPDATE ${q("workflow_inbox")} SET ${q("consumed_by_step")} = ?, ${q("consumed_at")} = ? WHERE ${q("id")} = ? AND ${q("consumed_by_step")} IS NULL`,
                      [stepKey, nowIso, msg.id],
                      { role: "write" }
                    )
                    return upd.rowCount > 0 ? msg.message_json : null
                  })
                )
                .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

              const toRecord = claimedJson ?? "null"
              yield* upsertCompletedStep({
                runId,
                stepKey,
                stepIndex: idx,
                outputJson: toRecord,
                attempts: 1,
                startedAt: nowIso,
                completedAt: nowIso
              })
              if (claimedJson === null) return undefined
              const parsed = JSON.parse(claimedJson)
              if (recvOpts?.schema) {
                return yield* Schema.decodeUnknownEffect(recvOpts.schema)(parsed).pipe(
                  Effect.mapError(
                    (cause) =>
                      new WorkflowError({
                        code: "validation_failed",
                        runId,
                        stepKey,
                        message: `Optional inbox validation failed: ${String(cause)}`,
                        cause
                      })
                  )
                )
              }
              return parsed
            }) as unknown as Effect.Effect<any, WorkflowError>
        }

        const runExit = yield* Effect.exit(wf.run(ctx, inputValue))
        const finishIso = new Date(yield* Clock.currentTimeMillis).toISOString()

        if (Exit.isSuccess(runExit)) {
          // Verify run wasn't concurrently cancelled before committing final output
          const statusRows = yield* db
            .query<{ readonly status: string }>(
              `SELECT ${q("status")} FROM ${q("workflow_runs")} WHERE ${q("id")} = ?`,
              [runId],
              { role: "write" }
            )
            .pipe(Effect.mapError((e) => mapDbErr(e, runId)))
          if (statusRows[0]?.status === "cancelled") {
            return {
              runId,
              status: "cancelled",
              activeWorkersAfter: activeWorkers
            }
          }

          const validatedOutput = yield* Schema.decodeUnknownEffect(wf.output)(runExit.value).pipe(
            Effect.mapError(
              (cause) =>
                new WorkflowError({
                  code: "validation_failed",
                  runId,
                  message: `Workflow "${wf.name}" output validation failed: ${String(cause)}`,
                  cause
                })
            )
          )

          yield* db
            .exec(
              `UPDATE ${q("workflow_runs")} SET ${q("status")} = 'completed', ${q("output_json")} = ?, ${q("lease_owner")} = NULL, ${q("lease_expires_at")} = NULL, ${q("updated_at")} = ?, ${q("completed_at")} = ? WHERE ${q("id")} = ? AND ${q("status")} != 'cancelled'`,
              [JSON.stringify(validatedOutput), finishIso, finishIso, runId],
              { role: "write" }
            )
            .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

          return {
            runId,
            status: "completed",
            activeWorkersAfter: activeWorkers
          }
        }

        const errOpt = Exit.findErrorOption(runExit)
        const failure: unknown = errOpt._tag === "Some" ? errOpt.value : undefined

        if (failure instanceof WorkflowSuspendSignal) {
          if (failure.reason === "cancelled") {
            yield* db
              .exec(
                `UPDATE ${q("workflow_runs")} SET ${q("lease_owner")} = NULL, ${q("lease_expires_at")} = NULL, ${q("updated_at")} = ? WHERE ${q("id")} = ?`,
                [finishIso, runId],
                { role: "write" }
              )
              .pipe(Effect.mapError((e) => mapDbErr(e, runId)))
            return {
              runId,
              status: "cancelled",
              activeWorkersAfter: activeWorkers
            }
          }

          const nextStatus: WorkflowRunStatus =
            failure.reason === "sleep"
              ? "waiting_sleep"
              : failure.reason === "token"
                ? "waiting_token"
                : "waiting_inbox"

          yield* db
            .exec(
              `UPDATE ${q("workflow_runs")} SET ${q("status")} = ?, ${q("lease_owner")} = NULL, ${q("lease_expires_at")} = NULL, ${q("updated_at")} = ? WHERE ${q("id")} = ? AND ${q("status")} != 'cancelled'`,
              [nextStatus, finishIso, runId],
              { role: "write" }
            )
            .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

          return {
            runId,
            status: nextStatus,
            activeWorkersAfter: activeWorkers
          }
        }

        const errMsg =
          failure instanceof WorkflowError
            ? failure.message
            : String(runExit.cause)

        yield* db
          .exec(
            `UPDATE ${q("workflow_runs")} SET ${q("status")} = 'failed', ${q("error_json")} = ?, ${q("lease_owner")} = NULL, ${q("lease_expires_at")} = NULL, ${q("updated_at")} = ?, ${q("completed_at")} = ? WHERE ${q("id")} = ? AND ${q("status")} != 'cancelled'`,
            [JSON.stringify({ message: errMsg }), finishIso, finishIso, runId],
            { role: "write" }
          )
          .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

        return {
          runId,
          status: "failed",
          activeWorkersAfter: activeWorkers
        }
      })

    const claimAndExecuteRun = (
      runId: string,
      workerId: string,
      leaseMs: number
    ): Effect.Effect<WorkflowAdvanceResult, WorkflowError> =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis
        const nowIso = new Date(nowMs).toISOString()
        const leaseExpiresIso = new Date(nowMs + Math.max(1_000, leaseMs)).toISOString()

        // Promote due sleeping runs whose `wake_at <= nowIso`
        yield* db
          .exec(
            `UPDATE ${q("workflow_runs")} SET ${q("status")} = 'pending', ${q("updated_at")} = ? WHERE ${q("id")} = ? AND ${q("status")} = 'waiting_sleep' AND EXISTS (SELECT 1 FROM ${q("workflow_waits")} w WHERE w.${q("run_id")} = ${q("workflow_runs")}.${q("id")} AND w.${q("status")} = 'waiting' AND w.${q("wake_at")} <= ?)`,
            [nowIso, runId, nowIso],
            { role: "write" }
          )
          .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

        // Promote waiting_inbox runs if an unconsumed inbox message arrived concurrently
        yield* db
          .exec(
            `UPDATE ${q("workflow_runs")} SET ${q("status")} = 'pending', ${q("updated_at")} = ? WHERE ${q("id")} = ? AND ${q("status")} = 'waiting_inbox' AND EXISTS (SELECT 1 FROM ${q("workflow_inbox")} i WHERE i.${q("run_id")} = ${q("workflow_runs")}.${q("id")} AND i.${q("consumed_by_step")} IS NULL)`,
            [nowIso, runId],
            { role: "write" }
          )
          .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

        // Atomic lease acquisition (guarantees single-worker exclusivity even under concurrent workers)
        const claimRes = yield* db
          .exec(
            `UPDATE ${q("workflow_runs")} SET ${q("status")} = 'running', ${q("lease_owner")} = ?, ${q("lease_expires_at")} = ?, ${q("attempt")} = ${q("attempt")} + 1, ${q("updated_at")} = ? WHERE ${q("id")} = ? AND ${q("status")} IN ('pending', 'running') AND (${q("lease_expires_at")} IS NULL OR ${q("lease_expires_at")} <= ?)`,
            [workerId, leaseExpiresIso, nowIso, runId, nowIso],
            { role: "write" }
          )
          .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

        if (claimRes.rowCount === 0) {
          return {
            runId: null,
            status: "idle",
            activeWorkersAfter: activeWorkers
          }
        }

        const runRows = yield* db
          .query<{
            readonly workflow_name: string
            readonly input_json: string
          }>(
            `SELECT ${q("workflow_name")}, ${q("input_json")} FROM ${q("workflow_runs")} WHERE ${q("id")} = ?`,
            [runId],
            { role: "write" }
          )
          .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

        const runRow = runRows[0]
        if (!runRow) {
          return { runId: null, status: "idle", activeWorkersAfter: activeWorkers }
        }

        const wf = registry.get(runRow.workflow_name)
        if (!wf) {
          return yield* new WorkflowError({
            code: "unknown_workflow",
            runId,
            message: `Unregistered workflow "${runRow.workflow_name}".`
          })
        }

        const decodedInput = yield* Schema.decodeUnknownEffect(wf.input)(
          JSON.parse(runRow.input_json)
        ).pipe(
          Effect.mapError(
            (cause) =>
              new WorkflowError({
                code: "validation_failed",
                runId,
                message: `Workflow input decode failed: ${String(cause)}`,
                cause
              })
          )
        )

        activeWorkers += 1
        return yield* Effect.ensuring(
          Effect.map(executeRunBody(runId, wf, decodedInput), (res) => ({
            ...res,
            // Report active workers after releasing this fiber slot (`0` when suspended on sleep!)
            activeWorkersAfter: Math.max(0, activeWorkers - 1)
          })),
          Effect.sync(() => {
            activeWorkers = Math.max(0, activeWorkers - 1)
          })
        )
      })

    const api: WorkflowApi = {
      register(workflow) {
        registry.set(workflow.name, workflow)
      },

      start: Effect.fn("Workflow.start")(function* (workflow, input, startOpts) {
        registry.set(workflow.name, workflow)
        const validated = yield* Schema.decodeUnknownEffect(workflow.input)(input).pipe(
          Effect.mapError(
            (cause) =>
              new WorkflowError({
                code: "validation_failed",
                message: `Invalid workflow input for "${workflow.name}": ${String(cause)}`,
                cause
              })
          )
        )
        const runId = startOpts?.runId ?? `wfrun_${randomUUID()}`
        const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()

        yield* db
          .exec(
            `INSERT INTO ${q("workflow_runs")} (${q("id")}, ${q("workflow_name")}, ${q("status")}, ${q("input_json")}, ${q("output_json")}, ${q("error_json")}, ${q("attempt")}, ${q("lease_owner")}, ${q("lease_expires_at")}, ${q("created_at")}, ${q("updated_at")}, ${q("completed_at")}) VALUES (?, ?, 'pending', ?, NULL, NULL, 0, NULL, NULL, ?, ?, NULL)`,
            [runId, workflow.name, JSON.stringify(validated), nowIso, nowIso],
            { role: "write" }
          )
          .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

        return { runId }
      }),

      advanceRun: Effect.fn("Workflow.advanceRun")(function* (runId, advOpts) {
        const workerId = advOpts?.workerId ?? `worker_${randomUUID().slice(0, 8)}`
        const leaseMs = advOpts?.leaseMs ?? 30_000
        return yield* claimAndExecuteRun(runId, workerId, leaseMs)
      }),

      advanceNext: Effect.fn("Workflow.advanceNext")(function* (advOpts) {
        const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()

        const candidates = yield* db
          .query<{ readonly id: string }>(
            `SELECT ${q("id")} FROM ${q("workflow_runs")} WHERE (${q("status")} IN ('pending', 'running') AND (${q("lease_expires_at")} IS NULL OR ${q("lease_expires_at")} <= ?)) OR (${q("status")} = 'waiting_sleep' AND EXISTS (SELECT 1 FROM ${q("workflow_waits")} w WHERE w.${q("run_id")} = ${q("workflow_runs")}.${q("id")} AND w.${q("status")} = 'waiting' AND w.${q("wake_at")} <= ?)) OR (${q("status")} = 'waiting_inbox' AND EXISTS (SELECT 1 FROM ${q("workflow_inbox")} i WHERE i.${q("run_id")} = ${q("workflow_runs")}.${q("id")} AND i.${q("consumed_by_step")} IS NULL)) ORDER BY ${q("created_at")} ASC, ${q("id")} ASC LIMIT 5`,
            [nowIso, nowIso],
            { role: "write" }
          )
          .pipe(Effect.mapError((e) => mapDbErr(e)))

        const workerId = advOpts?.workerId ?? `worker_${randomUUID().slice(0, 8)}`
        const leaseMs = advOpts?.leaseMs ?? 30_000

        for (const cand of candidates) {
          const res = yield* claimAndExecuteRun(cand.id, workerId, leaseMs)
          if (res.runId !== null) {
            return res
          }
        }
        return {
          runId: null,
          status: "idle",
          activeWorkersAfter: activeWorkers
        }
      }),

      advanceAllReady: Effect.fn("Workflow.advanceAllReady")(function* (allOpts) {
        const maxIter = allOpts?.maxIterations ?? 200
        let count = 0
        while (count < maxIter) {
          const res = yield* api.advanceNext()
          if (res.runId === null) break
          count += 1
        }
        return count
      }),

      getRun: <Output = unknown>(
        runId: string
      ): Effect.Effect<WorkflowRunSnapshot<Output>, WorkflowError> =>
        Effect.gen(function* () {
          const rows = yield* db
            .query<{
              readonly id: string
              readonly workflow_name: string
              readonly status: WorkflowRunStatus
              readonly attempt: number
              readonly input_json: string
              readonly output_json: string | null
              readonly error_json: string | null
              readonly lease_owner: string | null
              readonly lease_expires_at: string | null
              readonly created_at: string
              readonly updated_at: string
              readonly completed_at: string | null
            }>(
              `SELECT ${q("id")}, ${q("workflow_name")}, ${q("status")}, ${q("attempt")}, ${q("input_json")}, ${q("output_json")}, ${q("error_json")}, ${q("lease_owner")}, ${q("lease_expires_at")}, ${q("created_at")}, ${q("updated_at")}, ${q("completed_at")} FROM ${q("workflow_runs")} WHERE ${q("id")} = ?`,
              [runId],
              { role: "write" }
            )
            .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

          const r = rows[0]
          if (!r) {
            return yield* new WorkflowError({
              code: "run_not_found",
              runId,
              message: `Workflow run "${runId}" not found.`
            })
          }

          return {
            id: r.id,
            workflowName: r.workflow_name,
            status: r.status,
            attempt: Number(r.attempt),
            input: JSON.parse(r.input_json),
            output: r.output_json !== null ? (JSON.parse(r.output_json) as Output) : null,
            error: r.error_json !== null ? JSON.parse(r.error_json) : null,
            leaseOwner: r.lease_owner,
            leaseExpiresAt: r.lease_expires_at,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
            completedAt: r.completed_at
          } satisfies WorkflowRunSnapshot<Output>
        }),

      listPendingTokens: Effect.fn("Workflow.listPendingTokens")(function* (runId) {
        const nowMs = yield* Clock.currentTimeMillis
        const rows = yield* db
          .query<{
            readonly token_id: string
            readonly token_name: string
            readonly step_key: string
            readonly status: string
            readonly expires_at: string | null
          }>(
            `SELECT ${q("token_id")}, ${q("token_name")}, ${q("step_key")}, ${q("status")}, ${q("expires_at")} FROM ${q("workflow_tokens")} WHERE ${q("run_id")} = ? ORDER BY ${q("step_key")} ASC`,
            [runId],
            { role: "write" }
          )
          .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

        return rows.map((r) => {
          const expMs = r.expires_at ? new Date(r.expires_at).getTime() : nowMs + 7 * 86_400_000
          return {
            tokenId: r.token_id,
            tokenName: r.token_name,
            stepKey: r.step_key,
            status: r.status,
            signedResumeUrl: createSignedResumeUrl({
              baseUrl: callbackBaseUrl,
              tokenId: r.token_id,
              expiresAtMs: expMs,
              secret: signingSecret
            })
          }
        })
      }),

      resumeWithToken: Effect.fn("Workflow.resumeWithToken")(function* (tokenId, payload) {
        const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()

        return yield* db
          .transaction(
            Effect.gen(function* () {
              const tokRows = yield* db.query<{
                readonly run_id: string
                readonly status: string
                readonly expires_at: string | null
              }>(
                `SELECT ${q("run_id")}, ${q("status")}, ${q("expires_at")} FROM ${q("workflow_tokens")} WHERE ${q("token_id")} = ?`,
                [tokenId],
                { role: "write" }
              )
              const tok = tokRows[0]
              if (!tok) {
                return yield* Effect.fail(
                  new WorkflowError({
                    code: "token_not_found",
                    message: `Workflow token "${tokenId}" not found.`
                  })
                )
              }

              // Double-resume idempotency: if already resumed/consumed, preserve first winner!
              if (tok.status === "resumed") {
                return {
                  resumed: false,
                  alreadyConsumed: true,
                  runId: tok.run_id,
                  tokenId
                } satisfies ResumeTokenResult
              }

              if (tok.status === "cancelled") {
                return {
                  resumed: false,
                  alreadyConsumed: false,
                  runId: tok.run_id,
                  tokenId
                } satisfies ResumeTokenResult
              }

              if (tok.expires_at !== null && nowIso >= tok.expires_at) {
                yield* db.exec(
                  `UPDATE ${q("workflow_tokens")} SET ${q("status")} = 'expired' WHERE ${q("token_id")} = ?`,
                  [tokenId],
                  { role: "write" }
                )
                return yield* Effect.fail(
                  new WorkflowError({
                    code: "token_expired",
                    runId: tok.run_id,
                    message: `Workflow token "${tokenId}" expired at ${tok.expires_at}.`
                  })
                )
              }

              // Atomic CAS (`WHERE status = 'pending'`) so concurrent resumes settle single-winner!
              const upd = yield* db.exec(
                `UPDATE ${q("workflow_tokens")} SET ${q("status")} = 'resumed', ${q("payload_json")} = ? WHERE ${q("token_id")} = ? AND ${q("status")} = 'pending'`,
                [JSON.stringify(payload), tokenId],
                { role: "write" }
              )

              if (upd.rowCount === 0) {
                return {
                  resumed: false,
                  alreadyConsumed: true,
                  runId: tok.run_id,
                  tokenId
                } satisfies ResumeTokenResult
              }

              yield* db.exec(
                `UPDATE ${q("workflow_runs")} SET ${q("status")} = 'pending', ${q("updated_at")} = ? WHERE ${q("id")} = ? AND ${q("status")} = 'waiting_token'`,
                [nowIso, tok.run_id],
                { role: "write" }
              )

              return {
                resumed: true,
                alreadyConsumed: false,
                runId: tok.run_id,
                tokenId
              } satisfies ResumeTokenResult
            })
          )
          .pipe(
            Effect.mapError((err) =>
              err instanceof WorkflowError ? err : mapDbErr(err)
            )
          )
      }),

      completeToken: Effect.fn("Workflow.completeToken")(function* (tokenId, schema, payload) {
        const validated = yield* Schema.decodeUnknownEffect(schema)(payload).pipe(
          Effect.mapError(
            (cause) =>
              new WorkflowError({
                code: "validation_failed",
                message: `Token completion payload failed validation: ${String(cause)}`,
                cause
              })
          )
        )
        return yield* api.resumeWithToken(tokenId, validated)
      }),

      sendToInbox: Effect.fn("Workflow.sendToInbox")(function* (runId, inboxName, payload) {
        const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
        const msgId = `wfinbox_${randomUUID()}`

        yield* db
          .transaction(
            Effect.gen(function* () {
              yield* db.exec(
                `INSERT INTO ${q("workflow_inbox")} (${q("id")}, ${q("run_id")}, ${q("inbox_name")}, ${q("message_json")}, ${q("consumed_by_step")}, ${q("created_at")}, ${q("consumed_at")}) VALUES (?, ?, ?, ?, NULL, ?, NULL)`,
                [msgId, runId, inboxName, JSON.stringify(payload), nowIso],
                { role: "write" }
              )
              yield* db.exec(
                `UPDATE ${q("workflow_runs")} SET ${q("status")} = 'pending', ${q("updated_at")} = ? WHERE ${q("id")} = ? AND ${q("status")} = 'waiting_inbox'`,
                [nowIso, runId],
                { role: "write" }
              )
            })
          )
          .pipe(Effect.mapError((e) => mapDbErr(e, runId)))

        return { messageId: msgId }
      }),

      sendInbox: (runId, inboxName, payload) => api.sendToInbox(runId, inboxName, payload),

      cancel: Effect.fn("Workflow.cancel")(function* (runId) {
        const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
        return yield* db
          .transaction(
            Effect.gen(function* () {
              const res = yield* db.exec(
                `UPDATE ${q("workflow_runs")} SET ${q("status")} = 'cancelled', ${q("lease_owner")} = NULL, ${q("lease_expires_at")} = NULL, ${q("updated_at")} = ?, ${q("completed_at")} = ? WHERE ${q("id")} = ? AND ${q("status")} NOT IN ('completed', 'failed', 'cancelled')`,
                [nowIso, nowIso, runId],
                { role: "write" }
              )
              if (res.rowCount > 0) {
                yield* db.exec(
                  `UPDATE ${q("workflow_waits")} SET ${q("status")} = 'cancelled' WHERE ${q("run_id")} = ? AND ${q("status")} = 'waiting'`,
                  [runId],
                  { role: "write" }
                )
                yield* db.exec(
                  `UPDATE ${q("workflow_tokens")} SET ${q("status")} = 'cancelled' WHERE ${q("run_id")} = ? AND ${q("status")} = 'pending'`,
                  [runId],
                  { role: "write" }
                )
              }
              return { cancelled: res.rowCount > 0 }
            })
          )
          .pipe(Effect.mapError((e) => mapDbErr(e, runId)))
      }),

      pruneExpiredTokens: Effect.fn("Workflow.pruneExpiredTokens")(function* (pruneOpts) {
        const nowMs = yield* Clock.currentTimeMillis
        const ageMs =
          pruneOpts?.olderThan !== undefined
            ? Math.max(0, Math.trunc(Duration.toMillis(Duration.fromInputUnsafe(pruneOpts.olderThan))))
            : 0
        const cutoffIso = new Date(nowMs - ageMs).toISOString()
        const res = yield* db
          .exec(
            `DELETE FROM ${q("workflow_tokens")} WHERE ${q("expires_at")} IS NOT NULL AND ${q("expires_at")} <= ? AND ${q("status")} IN ('pending', 'expired')`,
            [cutoffIso],
            { role: "write" }
          )
          .pipe(Effect.mapError((e) => mapDbErr(e)))
        return res.rowCount
      }),

      activeWorkerCount: () => activeWorkers,

      createSignedResumeUrl: (params) =>
        createSignedResumeUrl({
          baseUrl: params.baseUrl ?? callbackBaseUrl,
          tokenId: params.tokenId,
          expiresAtMs: params.expiresAtMs,
          secret: signingSecret
        }),

      verifySignedResumeUrl: (url, nowMs) =>
        verifySignedResumeUrl({
          url,
          secret: signingSecret,
          nowMs
        })
    }

    return api
  })
}

export function makeWorkflowLayer(
  options: MakeWorkflowLayerOptions = {}
): Layer.Layer<WorkflowService, WorkflowError, Db> {
  return Layer.effect(
    WorkflowService,
    Effect.map(makeWorkflowService(options), (api) => WorkflowService.of(api))
  )
}
