import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Clock, Context, Effect, Layer } from "effect"
import { loadWorkspaceFunctionEnvConfig } from "./ServerEnvConfig.ts"
import {
  type ActionEffectKind,
  type ActionScopeKind,
  admitCasRevision,
  canonicalJsonStringify
} from "@openagentsinc/shared/action-catalog.ts"
import { isHardCutoffDecision } from "@openagentsinc/shared/autonomous-substrate.ts"
import {
  admitDecideBatch,
  admitFunctionInvoke,
  canBuildWorkspaceFunction,
  computeEffectiveScheduleIntervalSec,
  computeUpcomingScheduleFiresMs,
  type DecideQuestionSpec,
  evaluateCalibratedDecideBatch,
  FN_MAX_LOG_BYTES,
  isValidIanaTimezone,
  parseScheduleRrule,
  validateJsonAgainstContract,
  type WorkspaceFunctionLifecycleState,
  type WorkspaceFunctionRuntime
} from "@openagentsinc/shared/workspace-functions.ts"
import {
  type ActionCallerContext,
  ActionInvokeError,
  ActionInvokeService,
  type ActionInvokeServiceApi,
  type RegisteredActionHandlerSpec
} from "./ActionInvokeService.ts"
import { getWorkspaceFunctionStarterTemplate } from "./workspaceFunctionTemplates.ts"
import {
  AutonomousSubstrateService,
  type AutonomousSubstrateServiceApi
} from "./AutonomousSubstrateService.ts"
import { PersistedMap, type SubstratePersistenceAdapter } from "./substrateSqliteStore.ts"
import {
  WorkloadGovernanceService,
  type WorkloadGovernanceServiceApi
} from "./WorkloadGovernanceService.ts"

interface StoredFunctionRevision {
  readonly revision: number
  readonly sha256: string
  readonly runtime: WorkspaceFunctionRuntime
  readonly entrypoint: string
  readonly sourceCode: string
  readonly inputSchema: Readonly<Record<string, unknown>>
  readonly outputSchema: Readonly<Record<string, unknown>>
  readonly builtAtMs: number
}

interface StoredWorkspaceFunctionDoc {
  readonly functionId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly ownerAccountId: string
  name: string
  description: string
  runtime: WorkspaceFunctionRuntime
  principalId: string
  maxEffect: ActionEffectKind
  allowedActions: ReadonlyArray<string>
  state: WorkspaceFunctionLifecycleState
  stagedSource: {
    readonly sourceCode: string
    readonly entrypoint: string
    readonly inputSchema: Readonly<Record<string, unknown>>
    readonly outputSchema: Readonly<Record<string, unknown>>
  } | null
  latestBuiltRevision: number
  deployedRevision: number | null
  activeRevision: number | null
  readonly revisions: Map<number, StoredFunctionRevision>
  readonly createdAtMs: number
  updatedAtMs: number
}

interface StoredFunctionRunDoc {
  readonly runId: string
  readonly functionId: string
  readonly revision: number
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly mode: "sync" | "background"
  status: "running" | "succeeded" | "failed"
  readonly input: Readonly<Record<string, unknown>>
  output: unknown
  stdout: string
  stderr: string
  exitCode: number | null
  error: { readonly code: string; readonly message: string } | null
  readonly startedAtMs: number
  finishedAtMs: number | null
}

interface StoredScheduleDoc {
  readonly scheduleId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly ownerAccountId?: string | undefined
  name: string
  rrule: string
  timezone: string
  payload: Readonly<Record<string, unknown>>
  paused: boolean
  revision: number
  fireCount: number
  delayedCount: number
  missedCount: number
  lastFiredAtMs: number | null
  readonly createdAtMs: number
  updatedAtMs: number
}

export interface ActiveScheduleSnapshot {
  readonly scheduleId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly ownerAccountId: string
  readonly name: string
  readonly rrule: string
  readonly timezone: string
  readonly paused: boolean
  readonly fireCount: number
  readonly lastFiredAtMs: number | null
  readonly createdAtMs: number
}

const NODE_RUNNER_SOURCE = `
import fs from "node:fs";
import path from "node:path";
import { env } from "node:process";
import { pathToFileURL } from "node:url";

const input = JSON.parse(fs.readFileSync(env.OA_FN_INPUT_FILE, "utf8"));
const modUrl = pathToFileURL(path.resolve(env.OA_FN_MODULE_FILE)).href;
const mod = await import(modUrl);
const entryName = env.OA_FN_ENTRYPOINT || "handler";
const fn = mod[entryName] ?? mod.default;
if (typeof fn !== "function") {
  throw new Error(\`Exported function '\${entryName}' not found.\`);
}
const result = await fn(input, {
  functionId: env.OA_FUNCTION_ID,
  runId: env.OA_FUNCTION_RUN_ID,
  scope: env.OA_SCOPE,
  scopeId: env.OA_SCOPE_ID,
  apiOrigin: env.OA_API_ORIGIN || env.OA_CONTROL_PLANE_ORIGIN,
  controlPlaneOrigin: env.OA_CONTROL_PLANE_ORIGIN,
  workloadToken: env.OA_WORKLOAD_TOKEN,
  egressProxyUrl: env.OA_EGRESS_PROXY_URL
});
fs.writeFileSync(env.OA_FN_OUTPUT_FILE, JSON.stringify(result === undefined ? null : result), "utf8");
`

const PYTHON_RUNNER_SOURCE = `
import importlib.util, json, os, inspect, asyncio

with open(os.environ["OA_FN_INPUT_FILE"], "r", encoding="utf-8") as f:
    payload = json.load(f)

spec = importlib.util.spec_from_file_location("oa_user_fn", os.environ["OA_FN_MODULE_FILE"])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
entry = os.environ.get("OA_FN_ENTRYPOINT") or "handler"
fn = getattr(mod, entry, None)
if not callable(fn):
    raise RuntimeError(f"Exported function '{entry}' not found.")

ctx = {
    "functionId": os.environ.get("OA_FUNCTION_ID"),
    "runId": os.environ.get("OA_FUNCTION_RUN_ID"),
    "scope": os.environ.get("OA_SCOPE"),
    "scopeId": os.environ.get("OA_SCOPE_ID"),
    "apiOrigin": os.environ.get("OA_API_ORIGIN") or os.environ.get("OA_CONTROL_PLANE_ORIGIN"),
    "controlPlaneOrigin": os.environ.get("OA_CONTROL_PLANE_ORIGIN"),
    "workloadToken": os.environ.get("OA_WORKLOAD_TOKEN"),
    "egressProxyUrl": os.environ.get("OA_EGRESS_PROXY_URL"),
}
res = fn(payload, ctx)
if inspect.isawaitable(res):
    res = asyncio.run(res)
with open(os.environ["OA_FN_OUTPUT_FILE"], "w", encoding="utf-8") as out:
    json.dump(res, out)
`

const scrubSecretToken = (text: string, secretToken: string): string =>
  secretToken.length >= 8 ? text.split(secretToken).join("[REDACTED_WORKLOAD_TOKEN]") : text

const buildSanitizedFunctionEnv = (params: {
  readonly runDir: string
  readonly inputFile: string
  readonly outputFile: string
  readonly moduleFile: string
  readonly entrypoint: string
  readonly functionId: string
  readonly runId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly origin: string
  readonly workloadToken: string
}): NodeJS.ProcessEnv => ({
  PATH: loadWorkspaceFunctionEnvConfig().path,
  HOME: params.runDir,
  TMPDIR: params.runDir,
  LANG: "C.UTF-8",
  NO_COLOR: "1",
  OA_FN_INPUT_FILE: params.inputFile,
  OA_FN_OUTPUT_FILE: params.outputFile,
  OA_FN_MODULE_FILE: params.moduleFile,
  OA_FN_ENTRYPOINT: params.entrypoint,
  OA_FUNCTION_ID: params.functionId,
  OA_FUNCTION_RUN_ID: params.runId,
  OA_SCOPE: params.scope,
  OA_SCOPE_ID: params.scopeId,
  OA_API_ORIGIN: params.origin,
  OA_CONTROL_PLANE_ORIGIN: params.origin,
  OA_EGRESS_PROXY_URL: `${params.origin}/api/v1/egress-proxy`,
  OA_WORKLOAD_TOKEN: params.workloadToken
})

export interface WorkspaceFunctionServiceApi {
  readonly invokeFunctionById: (params: {
    readonly caller: ActionCallerContext
    readonly scope: ActionScopeKind
    readonly scopeId: string
    readonly functionId: string
    readonly input: Readonly<Record<string, unknown>>
    readonly mode?: "sync" | "background" | undefined
    readonly timeoutSec?: number | undefined
    readonly workloadTtlSec?: number | undefined
  }) => Effect.Effect<{ readonly run: Record<string, unknown> }, ActionInvokeError>
  readonly listActiveSchedulesSync: () => ReadonlyArray<ActiveScheduleSnapshot>
}

export const makeWorkspaceFunctionServiceImpl = (deps: {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly workloadGovernance: WorkloadGovernanceServiceApi
  readonly autonomousSubstrate: AutonomousSubstrateServiceApi
  readonly persistence?: SubstratePersistenceAdapter | undefined
}): WorkspaceFunctionServiceApi => {
  const { actionInvoke, workloadGovernance, autonomousSubstrate, persistence } = deps
  const persist = persistence ?? actionInvoke.persistence

  const functions = new PersistedMap<StoredWorkspaceFunctionDoc>(
    persist,
    "workspace_fn.functions",
    {
      serialize: (f) => ({
        ...f,
        revisions: Array.from(f.revisions.entries())
      }),
      deserialize: (raw: any): StoredWorkspaceFunctionDoc => ({
        ...raw,
        revisions: new Map(
          Array.isArray(raw?.revisions)
            ? raw.revisions.map(([rev, doc]: [number, StoredFunctionRevision]) => [
                Number(rev),
                doc
              ])
            : []
        )
      })
    }
  )
  const functionRuns = new PersistedMap<StoredFunctionRunDoc>(persist, "workspace_fn.runs")
  const schedules = new PersistedMap<StoredScheduleDoc>(persist, "workspace_fn.schedules")

  const toPublicFunction = (f: StoredWorkspaceFunctionDoc) => ({
    function_id: f.functionId,
    scope: f.scope,
    scope_id: f.scopeId,
    name: f.name,
    description: f.description,
    runtime: f.runtime,
    principal_id: f.principalId,
    max_effect: f.maxEffect,
    allowed_actions: f.allowedActions,
    state: f.state,
    latest_built_revision: f.latestBuiltRevision,
    deployed_revision: f.deployedRevision,
    active_revision: f.activeRevision,
    created_at_ms: f.createdAtMs,
    updated_at_ms: f.updatedAtMs
  })

  const toPublicRun = (r: StoredFunctionRunDoc) => ({
    run_id: r.runId,
    function_id: r.functionId,
    revision: r.revision,
    scope: r.scope,
    scope_id: r.scopeId,
    mode: r.mode,
    status: r.status,
    output: r.output,
    exit_code: r.exitCode,
    error: r.error,
    started_at_ms: r.startedAtMs,
    finished_at_ms: r.finishedAtMs
  })

  const executeChildProcessRun = async (params: {
    readonly fnDoc: StoredWorkspaceFunctionDoc
    readonly revDoc: StoredFunctionRevision
    readonly runDoc: StoredFunctionRunDoc
    readonly origin: string
    readonly timeoutSec: number
    readonly workloadToken: string
  }): Promise<void> => {
    const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-fn-run-"))
    fs.chmodSync(runDir, 0o700)
    const inputFile = path.join(runDir, "input.json")
    const outputFile = path.join(runDir, "output.json")
    const isPy = params.revDoc.runtime === "python3"
    const moduleFile = path.join(runDir, isPy ? "user_fn.py" : "user_fn.mjs")
    const runnerFile = path.join(runDir, isPy ? "runner.py" : "runner.mjs")

    try {
      fs.writeFileSync(inputFile, JSON.stringify(params.runDoc.input), { mode: 0o600 })
      fs.writeFileSync(moduleFile, params.revDoc.sourceCode, { mode: 0o600 })
      fs.writeFileSync(runnerFile, isPy ? PYTHON_RUNNER_SOURCE : NODE_RUNNER_SOURCE, {
        mode: 0o600
      })

      const childEnv = buildSanitizedFunctionEnv({
        runDir,
        inputFile,
        outputFile,
        moduleFile,
        entrypoint: params.revDoc.entrypoint,
        functionId: params.fnDoc.functionId,
        runId: params.runDoc.runId,
        scope: params.runDoc.scope,
        scopeId: params.runDoc.scopeId,
        origin: params.origin,
        workloadToken: params.workloadToken
      })

      const cmd = isPy ? "python3" : process.execPath
      const exitResult = await new Promise<{
        readonly code: number | null
        readonly timedOut: boolean
        readonly stdout: string
        readonly stderr: string
      }>((resolve) => {
        const proc = spawn(cmd, [runnerFile], {
          cwd: runDir,
          env: childEnv,
          stdio: ["ignore", "pipe", "pipe"]
        })
        let stdoutBuf = ""
        let stderrBuf = ""
        let timedOut = false

        const appendBounded = (prev: string, chunk: Buffer): string => {
          if (Buffer.byteLength(prev, "utf8") >= FN_MAX_LOG_BYTES) return prev
          const combined = prev + chunk.toString("utf8")
          return combined.length > FN_MAX_LOG_BYTES
            ? combined.slice(0, FN_MAX_LOG_BYTES)
            : combined
        }

        proc.stdout.on("data", (c: Buffer) => {
          stdoutBuf = appendBounded(stdoutBuf, c)
        })
        proc.stderr.on("data", (c: Buffer) => {
          stderrBuf = appendBounded(stderrBuf, c)
        })

        const timer = setTimeout(() => {
          timedOut = true
          proc.kill("SIGKILL")
        }, params.timeoutSec * 1000)

        proc.on("close", (code) => {
          clearTimeout(timer)
          resolve({ code, timedOut, stdout: stdoutBuf, stderr: stderrBuf })
        })
        proc.on("error", (err) => {
          clearTimeout(timer)
          resolve({
            code: 127,
            timedOut: false,
            stdout: stdoutBuf,
            stderr: `${stderrBuf}\n${err.message}`
          })
        })
      })

      params.runDoc.stdout = scrubSecretToken(exitResult.stdout, params.workloadToken)
      params.runDoc.stderr = scrubSecretToken(exitResult.stderr, params.workloadToken)
      params.runDoc.exitCode = exitResult.code

      if (exitResult.timedOut) {
        params.runDoc.status = "failed"
        params.runDoc.error = {
          code: "function_timeout",
          message: `Function exceeded ${params.timeoutSec}s execution deadline.`
        }
        params.runDoc.finishedAtMs = Date.now()
        functionRuns.set(params.runDoc.runId, params.runDoc)
        return
      }

      if (exitResult.code !== 0 || !fs.existsSync(outputFile)) {
        params.runDoc.status = "failed"
        params.runDoc.error = {
          code: "function_runtime_error",
          message:
            params.runDoc.stderr.trim() ||
            `Function exited with code ${String(exitResult.code)}.`
        }
        params.runDoc.finishedAtMs = Date.now()
        functionRuns.set(params.runDoc.runId, params.runDoc)
        return
      }

      const rawOutput = JSON.parse(fs.readFileSync(outputFile, "utf8")) as unknown
      const outValid = validateJsonAgainstContract(params.revDoc.outputSchema, rawOutput)
      if (!outValid.ok) {
        params.runDoc.status = "failed"
        params.runDoc.error = {
          code: "contract_output_invalid",
          message: `Function output violated output_schema: ${outValid.reason}`
        }
        params.runDoc.finishedAtMs = Date.now()
        functionRuns.set(params.runDoc.runId, params.runDoc)
        return
      }

      params.runDoc.output = rawOutput
      params.runDoc.status = "succeeded"
      params.runDoc.finishedAtMs = Date.now()
      functionRuns.set(params.runDoc.runId, params.runDoc)
    } finally {
      try {
        fs.rmSync(runDir, { recursive: true, force: true })
      } catch {
        // ignore
      }
    }
  }

  const invokeFunctionById: WorkspaceFunctionServiceApi["invokeFunctionById"] = (params) =>
    Effect.gen(function*() {
      const fnDoc = functions.get(params.functionId)
      if (!fnDoc || fnDoc.scope !== params.scope || fnDoc.scopeId !== params.scopeId) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 404,
            code: "resource_not_found",
            message: `Function '${params.functionId}' not found.`
          })
        )
      }

      const mode = params.mode === "background" ? "background" : "sync"
      const isSync = mode === "sync"
      const timeoutSec = params.timeoutSec ?? (isSync ? 15 : 120)
      const workloadTtlSec = params.workloadTtlSec ?? Math.min(300, Math.max(30, timeoutSec))
      const cutoffTier = autonomousSubstrate.getScopeCutoffTier(params.scope, params.scopeId)
      const isActive = fnDoc.state === "active" && fnDoc.activeRevision !== null

      const admission = admitFunctionInvoke({
        isActive,
        isSync,
        timeoutSec,
        workloadTtlSec,
        cutoffHardTripped: isHardCutoffDecision(cutoffTier)
      })
      if (admission === "cutoff") {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 429,
            code: "cutoff_active",
            message: "Workspace spend/failure cutoff guard is active; function invocation halted."
          })
        )
      }
      if (admission === "not_active") {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 409,
            code: "function_not_active",
            message: `Function '${fnDoc.functionId}' has no active deployed revision.`
          })
        )
      }
      if (admission === "bad_bounds") {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 400,
            code: "invalid_input",
            message:
              "Invalid function timeout (sync 1..60s, background 1..1740s) or workload_ttl_seconds (1..300s)."
          })
        )
      }

      const revDoc = fnDoc.revisions.get(fnDoc.activeRevision!)!
      const inCheck = validateJsonAgainstContract(revDoc.inputSchema, params.input)
      if (!inCheck.ok) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 400,
            code: "contract_input_invalid",
            message: `Function input violated input_schema: ${inCheck.reason}`
          })
        )
      }

      // Mint non-transitive <=300s workload token bound ONLY to function's own principal grants!
      const minted = workloadGovernance.mintRunScopedWorkloadToken({
        ownerAccountId: fnDoc.ownerAccountId,
        principalId: fnDoc.principalId,
        label: `fn:${fnDoc.name}@r${revDoc.revision}`,
        scope: params.scope,
        scopeId: params.scopeId,
        maxEffect: fnDoc.maxEffect,
        allowedActions: fnDoc.allowedActions,
        ttlSeconds: workloadTtlSec
      })

      const runDoc: StoredFunctionRunDoc = {
        runId: `frun_${randomBytes(8).toString("hex")}`,
        functionId: fnDoc.functionId,
        revision: revDoc.revision,
        scope: params.scope,
        scopeId: params.scopeId,
        mode,
        status: "running",
        input: params.input,
        output: null,
        stdout: "",
        stderr: "",
        exitCode: null,
        error: null,
        startedAtMs: Date.now(),
        finishedAtMs: null
      }
      functionRuns.set(runDoc.runId, runDoc)

      const origin = params.caller.origin || "http://127.0.0.1:3000"
      if (!isSync) {
        void executeChildProcessRun({
          fnDoc,
          revDoc,
          runDoc,
          origin,
          timeoutSec,
          workloadToken: minted.token
        })
        return { run: toPublicRun(runDoc) }
      }

      yield* Effect.promise(() =>
        executeChildProcessRun({
          fnDoc,
          revDoc,
          runDoc,
          origin,
          timeoutSec,
          workloadToken: minted.token
        })
      )
      return { run: toPublicRun(runDoc) }
    })

  // Wire target_kind: "function" subscriptions on AutonomousSubstrateService!
  autonomousSubstrate.setFunctionTargetExecutor(
    ({ caller, scope, scopeId, functionId, occurrence }) =>
      invokeFunctionById({
        caller,
        scope,
        scopeId,
        functionId,
        input: {
          occurrence_id: occurrence.occurrenceId,
          event_type: occurrence.eventType,
          subject: occurrence.subject,
          data: occurrence.data
        },
        mode: "sync"
      }).pipe(Effect.map((r) => ({ run_id: String(r.run["run_id"]) })))
  )

  const objSchema = (required: ReadonlyArray<string> = []) => ({
    type: "object",
    ...(required.length > 0 ? { required } : {})
  })

  const specs: ReadonlyArray<RegisteredActionHandlerSpec> = [
    {
      name: "openagents.function.create",
      version: 1,
      description:
        "Create a user-deployable serverless function (`nodejs24` | `python3`) with pinned non-transitive workload permissions.",
      effect: "create",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["name"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const name = typeof input["name"] === "string" ? input["name"].trim() : ""
          if (name.length === 0 || name.length > 128) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Function 'name' must be 1..128 characters."
            })
          }
          const runtime: WorkspaceFunctionRuntime =
            input["runtime"] === "python3" ? "python3" : "nodejs24"
          const maxEffect =
            input["max_effect"] === "view" ||
            input["max_effect"] === "read" ||
            input["max_effect"] === "use" ||
            input["max_effect"] === "write" ||
            input["max_effect"] === "create" ||
            input["max_effect"] === "manage"
              ? input["max_effect"]
              : "use"
          const allowedActions = Array.isArray(input["allowed_actions"])
            ? input["allowed_actions"]
                .filter((x): x is string => typeof x === "string")
                .map((s) => s.trim())
                .filter((s) => s.length > 0)
            : ["openagents.docs.catalog_read"]
          const nowMs = Date.now()
          const functionId = `fn_${randomBytes(8).toString("hex")}`
          const principalId =
            typeof input["principal_id"] === "string" && input["principal_id"].trim().length > 0
              ? input["principal_id"].trim()
              : `sa_${functionId}`
          const doc: StoredWorkspaceFunctionDoc = {
            functionId,
            scope,
            scopeId,
            ownerAccountId: caller.accountId,
            name,
            description: typeof input["description"] === "string" ? input["description"] : "",
            runtime,
            principalId,
            maxEffect,
            allowedActions,
            state: "created",
            stagedSource: null,
            latestBuiltRevision: 0,
            deployedRevision: null,
            activeRevision: null,
            revisions: new Map(),
            createdAtMs: nowMs,
            updatedAtMs: nowMs
          }
          functions.set(doc.functionId, doc)
          return {
            function: toPublicFunction(doc),
            starter_template: getWorkspaceFunctionStarterTemplate(runtime)
          }
        })
    },
    {
      name: "openagents.function.starter_template",
      version: 1,
      description:
        "Return the canonical nodejs24 or python3 starter template dogfooding the generated OpenAgents Workspace SDK with OA_WORKLOAD_TOKEN and OA_API_ORIGIN.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: Effect.fn("WorkspaceFunctionService.starterTemplate")(function*({
        input
      }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
        const runtime: WorkspaceFunctionRuntime =
          input["runtime"] === "python3" ? "python3" : "nodejs24"
        return { template: getWorkspaceFunctionStarterTemplate(runtime) }
      })
    },
    {
      name: "openagents.function.list",
      version: 1,
      description: "List serverless functions in a workspace scope.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ scope, scopeId }) =>
        Effect.sync(() => {
          const items = Array.from(functions.values())
            .filter((f) => f.scope === scope && f.scopeId === scopeId)
            .map(toPublicFunction)
          return { functions: items, count: items.length }
        })
    },
    {
      name: "openagents.function.upload_source",
      version: 1,
      description:
        "Upload inline source code (<= 1 MiB) and JSON Schema input/output contracts for a serverless function.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["function_id", "source_code"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const id = typeof input["function_id"] === "string" ? input["function_id"].trim() : ""
          const sourceCode = typeof input["source_code"] === "string" ? input["source_code"] : ""
          const doc = functions.get(id)
          if (!doc || doc.scope !== scope || doc.scopeId !== scopeId) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Function '${id}' not found.`
            })
          }
          const sourceBytes = Buffer.byteLength(sourceCode, "utf8")
          if (!canBuildWorkspaceFunction("source_uploaded", sourceBytes)) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Function 'source_code' must be 1..1,048,576 UTF-8 bytes."
            })
          }
          const entrypoint =
            typeof input["entrypoint"] === "string" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(input["entrypoint"].trim())
              ? input["entrypoint"].trim()
              : "handler"
          const inputSchema =
            input["input_schema"] && typeof input["input_schema"] === "object" && !Array.isArray(input["input_schema"])
              ? (input["input_schema"] as Record<string, unknown>)
              : { type: "object" }
          const outputSchema =
            input["output_schema"] && typeof input["output_schema"] === "object" && !Array.isArray(input["output_schema"])
              ? (input["output_schema"] as Record<string, unknown>)
              : {}
          doc.stagedSource = { sourceCode, entrypoint, inputSchema, outputSchema }
          if (doc.state === "created") doc.state = "source_uploaded"
          doc.updatedAtMs = Date.now()
          return {
            function: toPublicFunction(doc),
            staged_bytes: sourceBytes
          }
        })
    },
    {
      name: "openagents.function.build",
      version: 1,
      description:
        "Build a content-addressed immutable revision from the staged function source and JSON Schema contract.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["function_id"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const id = typeof input["function_id"] === "string" ? input["function_id"].trim() : ""
          const doc = functions.get(id)
          if (!doc || doc.scope !== scope || doc.scopeId !== scopeId) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Function '${id}' not found.`
            })
          }
          const sourceBytes = doc.stagedSource
            ? Buffer.byteLength(doc.stagedSource.sourceCode, "utf8")
            : 0
          if (!doc.stagedSource || !canBuildWorkspaceFunction(doc.state, sourceBytes)) {
            throw new ActionInvokeError({
              status: 409,
              code: "source_required",
              message: "Upload function source via openagents.function.upload_source before building."
            })
          }
          const sha256 = createHash("sha256")
            .update(
              canonicalJsonStringify({
                runtime: doc.runtime,
                entrypoint: doc.stagedSource.entrypoint,
                sourceCode: doc.stagedSource.sourceCode,
                inputSchema: doc.stagedSource.inputSchema,
                outputSchema: doc.stagedSource.outputSchema
              }),
              "utf8"
            )
            .digest("hex")
          const nextRev = doc.latestBuiltRevision + 1
          const nowMs = Date.now()
          const revDoc: StoredFunctionRevision = {
            revision: nextRev,
            sha256,
            runtime: doc.runtime,
            entrypoint: doc.stagedSource.entrypoint,
            sourceCode: doc.stagedSource.sourceCode,
            inputSchema: doc.stagedSource.inputSchema,
            outputSchema: doc.stagedSource.outputSchema,
            builtAtMs: nowMs
          }
          doc.revisions.set(nextRev, revDoc)
          doc.latestBuiltRevision = nextRev
          if (doc.state === "source_uploaded") doc.state = "built"
          doc.updatedAtMs = nowMs
          return {
            function: toPublicFunction(doc),
            revision: nextRev,
            sha256
          }
        })
    },
    {
      name: "openagents.function.deploy",
      version: 1,
      description: "Deploy a built immutable function revision (optionally activating immediately).",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["function_id", "revision"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const id = typeof input["function_id"] === "string" ? input["function_id"].trim() : ""
          const rev = typeof input["revision"] === "number" ? Math.trunc(input["revision"]) : -1
          const doc = functions.get(id)
          if (!doc || doc.scope !== scope || doc.scopeId !== scopeId || !doc.revisions.has(rev)) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Function '${id}' revision ${rev} not found.`
            })
          }
          doc.deployedRevision = rev
          if (input["activate"] !== false) {
            doc.activeRevision = rev
            doc.state = "active"
          } else if (doc.state !== "active") {
            doc.state = "deployed"
          }
          doc.updatedAtMs = Date.now()
          return { function: toPublicFunction(doc) }
        })
    },
    {
      name: "openagents.function.activate",
      version: 1,
      description: "Activate a built/deployed immutable function revision.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["function_id", "revision"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const id = typeof input["function_id"] === "string" ? input["function_id"].trim() : ""
          const rev = typeof input["revision"] === "number" ? Math.trunc(input["revision"]) : -1
          const doc = functions.get(id)
          if (!doc || doc.scope !== scope || doc.scopeId !== scopeId || !doc.revisions.has(rev)) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Function '${id}' revision ${rev} not found.`
            })
          }
          doc.deployedRevision = rev
          doc.activeRevision = rev
          doc.state = "active"
          doc.updatedAtMs = Date.now()
          return { function: toPublicFunction(doc) }
        })
    },
    {
      name: "openagents.function.invoke",
      version: 1,
      description:
        "Invoke an active serverless function in `sync` (<= 60s) or `background` (<= 1,740s) mode under a non-transitive workload token.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["function_id"]),
      invoke: ({ caller, input, scope, scopeId }) => {
        const id = typeof input["function_id"] === "string" ? input["function_id"].trim() : ""
        const fnInput =
          input["input"] && typeof input["input"] === "object" && !Array.isArray(input["input"])
            ? (input["input"] as Record<string, unknown>)
            : {}
        const mode = input["mode"] === "background" ? "background" : "sync"
        const timeoutSec =
          typeof input["timeout_seconds"] === "number"
            ? Math.trunc(input["timeout_seconds"])
            : undefined
        const workloadTtlSec =
          typeof input["workload_ttl_seconds"] === "number"
            ? Math.trunc(input["workload_ttl_seconds"])
            : undefined
        return invokeFunctionById({
          caller,
          scope,
          scopeId,
          functionId: id,
          input: fnInput,
          mode,
          timeoutSec,
          workloadTtlSec
        })
      }
    },
    {
      name: "openagents.function.get_run",
      version: 1,
      description: "Get the status and validated output of a serverless function run.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["run_id"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const runId = typeof input["run_id"] === "string" ? input["run_id"].trim() : ""
          const r = functionRuns.get(runId)
          if (!r || r.scope !== scope || r.scopeId !== scopeId) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Function run '${runId}' not found.`
            })
          }
          return { run: toPublicRun(r) }
        })
    },
    {
      name: "openagents.function.logs",
      version: 1,
      description: "Read scrubbed stdout and stderr logs (<= 64 KiB) for a serverless function run.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["run_id"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const runId = typeof input["run_id"] === "string" ? input["run_id"].trim() : ""
          const r = functionRuns.get(runId)
          if (!r || r.scope !== scope || r.scopeId !== scopeId) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Function run '${runId}' not found.`
            })
          }
          return {
            run_id: r.runId,
            status: r.status,
            stdout: r.stdout,
            stderr: r.stderr,
            exit_code: r.exitCode
          }
        })
    },

    // ---- Decoupled RRULE Schedules (`openagents.schedule.*`) ----
    {
      name: "openagents.schedule.create",
      version: 1,
      description:
        "Create a decoupled IANA-timezone RRULE schedule that emits `schedule.due` onto the workspace event bus.",
      effect: "create",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["name", "rrule"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function*() {
          const name = typeof input["name"] === "string" ? input["name"].trim() : ""
          const rrule = typeof input["rrule"] === "string" ? input["rrule"].trim() : ""
          const timezone =
            typeof input["timezone"] === "string" && input["timezone"].trim().length > 0
              ? input["timezone"].trim()
              : "UTC"
          if (name.length === 0) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: "Schedule 'name' is required."
              })
            )
          }
          if (!isValidIanaTimezone(timezone)) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: `Invalid IANA timezone '${timezone}'.`
              })
            )
          }
          const parsed = parseScheduleRrule(rrule)
          if (!parsed.ok) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: parsed.reason
              })
            )
          }
          const payload =
            input["payload"] && typeof input["payload"] === "object" && !Array.isArray(input["payload"])
              ? (input["payload"] as Record<string, unknown>)
              : {}
          const nowMs = yield* Clock.currentTimeMillis
          const doc: StoredScheduleDoc = {
            scheduleId: `sched_${randomBytes(8).toString("hex")}`,
            scope,
            scopeId,
            ownerAccountId: caller.accountId,
            name,
            rrule,
            timezone,
            payload,
            paused: false,
            revision: 1,
            fireCount: 0,
            delayedCount: 0,
            missedCount: 0,
            lastFiredAtMs: null,
            createdAtMs: nowMs,
            updatedAtMs: nowMs
          }
          schedules.set(doc.scheduleId, doc)
          const cutoffDecision = autonomousSubstrate.getScopeCutoffTier(scope, scopeId)
          const effectiveIntervalSec = computeEffectiveScheduleIntervalSec({
            baseIntervalSec: parsed.value.baseIntervalSec,
            paused: doc.paused,
            cutoffDecision
          })
          return {
            schedule: {
              schedule_id: doc.scheduleId,
              name: doc.name,
              rrule: doc.rrule,
              timezone: doc.timezone,
              paused: doc.paused,
              revision: doc.revision,
              effective_interval_seconds: effectiveIntervalSec,
              upcoming_fires_ms: computeUpcomingScheduleFiresMs({
                parsed: parsed.value,
                fromMs: nowMs,
                effectiveIntervalSec
              })
            }
          }
        })
    },
    {
      name: "openagents.schedule.list",
      version: 1,
      description: "List decoupled RRULE schedules and their telemetry counters in a workspace scope.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ scope, scopeId }) =>
        Effect.sync(() => {
          const items = Array.from(schedules.values())
            .filter((s) => s.scope === scope && s.scopeId === scopeId)
            .map((s) => ({
              schedule_id: s.scheduleId,
              name: s.name,
              rrule: s.rrule,
              timezone: s.timezone,
              paused: s.paused,
              revision: s.revision,
              fire_count: s.fireCount,
              delayed_count: s.delayedCount,
              missed_count: s.missedCount,
              last_fired_at_ms: s.lastFiredAtMs
            }))
          return { schedules: items, count: items.length }
        })
    },
    {
      name: "openagents.schedule.pause",
      version: 1,
      description: "Pause an RRULE schedule with CAS expected_revision.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["schedule_id", "expected_revision"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const id = typeof input["schedule_id"] === "string" ? input["schedule_id"].trim() : ""
          const doc = schedules.get(id)
          if (!doc || doc.scope !== scope || doc.scopeId !== scopeId) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Schedule '${id}' not found.`
            })
          }
          const cas = admitCasRevision(
            true,
            typeof input["expected_revision"] === "number" ? input["expected_revision"] : undefined,
            doc.revision
          )
          if (cas !== "ok") {
            throw new ActionInvokeError({
              status: cas === "missing" ? 400 : 409,
              code: cas === "missing" ? "invalid_input" : "conflict",
              message: `Schedule revision mismatch (current ${doc.revision}).`,
              currentRevision: doc.revision
            })
          }
          doc.paused = true
          doc.revision += 1
          doc.updatedAtMs = Date.now()
          return { schedule_id: doc.scheduleId, paused: doc.paused, revision: doc.revision }
        })
    },
    {
      name: "openagents.schedule.resume",
      version: 1,
      description: "Resume a paused RRULE schedule with CAS expected_revision.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["schedule_id", "expected_revision"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const id = typeof input["schedule_id"] === "string" ? input["schedule_id"].trim() : ""
          const doc = schedules.get(id)
          if (!doc || doc.scope !== scope || doc.scopeId !== scopeId) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Schedule '${id}' not found.`
            })
          }
          const cas = admitCasRevision(
            true,
            typeof input["expected_revision"] === "number" ? input["expected_revision"] : undefined,
            doc.revision
          )
          if (cas !== "ok") {
            throw new ActionInvokeError({
              status: cas === "missing" ? 400 : 409,
              code: cas === "missing" ? "invalid_input" : "conflict",
              message: `Schedule revision mismatch (current ${doc.revision}).`,
              currentRevision: doc.revision
            })
          }
          doc.paused = false
          doc.revision += 1
          doc.updatedAtMs = Date.now()
          return { schedule_id: doc.scheduleId, paused: doc.paused, revision: doc.revision }
        })
    },
    {
      name: "openagents.schedule.preview_upcoming",
      version: 1,
      description:
        "Preview the next 5 upcoming fire timestamps and effective conserve-tier interval for an RRULE.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["rrule"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const rrule = typeof input["rrule"] === "string" ? input["rrule"].trim() : ""
          const timezone =
            typeof input["timezone"] === "string" && input["timezone"].trim().length > 0
              ? input["timezone"].trim()
              : "UTC"
          if (!isValidIanaTimezone(timezone)) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: `Invalid IANA timezone '${timezone}'.`
            })
          }
          const parsed = parseScheduleRrule(rrule)
          if (!parsed.ok) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: parsed.reason
            })
          }
          const fromMs =
            typeof input["from_ms"] === "number" ? Math.trunc(input["from_ms"]) : Date.now()
          const cutoffDecision = autonomousSubstrate.getScopeCutoffTier(scope, scopeId)
          const effectiveIntervalSec = computeEffectiveScheduleIntervalSec({
            baseIntervalSec: parsed.value.baseIntervalSec,
            paused: false,
            cutoffDecision
          })
          return {
            timezone,
            cutoff_decision: cutoffDecision,
            base_interval_seconds: parsed.value.baseIntervalSec,
            effective_interval_seconds: effectiveIntervalSec,
            upcoming_fires_ms: computeUpcomingScheduleFiresMs({
              parsed: parsed.value,
              fromMs,
              effectiveIntervalSec
            })
          }
        })
    },
    {
      name: "openagents.schedule.trigger_due",
      version: 1,
      description:
        "Emit a `schedule.due` event for an active schedule, waking subscribed Functions, Workflows, or Conversations.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["schedule_id"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function*() {
          const id = typeof input["schedule_id"] === "string" ? input["schedule_id"].trim() : ""
          const doc = schedules.get(id)
          if (!doc || doc.scope !== scope || doc.scopeId !== scopeId) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 404,
                code: "resource_not_found",
                message: `Schedule '${id}' not found.`
              })
            )
          }
          const parsed = parseScheduleRrule(doc.rrule)
          if (!parsed.ok) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: parsed.reason
              })
            )
          }
          const cutoffDecision = autonomousSubstrate.getScopeCutoffTier(scope, scopeId)
          const effectiveIntervalSec = computeEffectiveScheduleIntervalSec({
            baseIntervalSec: parsed.value.baseIntervalSec,
            paused: doc.paused,
            cutoffDecision
          })
          if (isHardCutoffDecision(cutoffDecision)) {
            doc.missedCount += 1
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 429,
                code: "cutoff_active",
                message: "Workspace cutoff guard is active; schedule firing halted."
              })
            )
          }
          if (doc.paused || effectiveIntervalSec <= 0) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 409,
                code: "schedule_paused",
                message: `Schedule '${doc.scheduleId}' is currently paused.`
              })
            )
          }

          const nowMs =
            typeof input["now_ms"] === "number" && Number.isFinite(input["now_ms"])
              ? Math.trunc(input["now_ms"])
              : yield* Clock.currentTimeMillis
          const delayedMs =
            typeof input["delayed_ms"] === "number" ? Math.max(0, Math.trunc(input["delayed_ms"])) : 0
          if (delayedMs > 0) doc.delayedCount += 1
          doc.fireCount += 1
          doc.lastFiredAtMs = nowMs
          doc.updatedAtMs = nowMs

          const dispatchEnv = yield* actionInvoke.invoke({
            caller,
            request: {
              action: "openagents.event.dispatch",
              scope,
              scope_id: scopeId,
              input: {
                event_type: "schedule.due",
                subject: doc.scheduleId,
                data: {
                  schedule_id: doc.scheduleId,
                  schedule_name: doc.name,
                  timezone: doc.timezone,
                  rrule: doc.rrule,
                  fire_count: doc.fireCount,
                  delayed_ms: delayedMs,
                  effective_interval_seconds: effectiveIntervalSec,
                  payload: doc.payload
                }
              },
              options: { version: 1 }
            }
          })

          return {
            schedule_id: doc.scheduleId,
            fire_count: doc.fireCount,
            effective_interval_seconds: effectiveIntervalSec,
            dispatch: dispatchEnv.result
          }
        })
    },

    // ---- Calibrated Single-Pass Structured Decisions (`openagents.model.decide`) ----
    {
      name: "openagents.model.decide",
      version: 1,
      description:
        "Evaluate 1..25 structured classification questions (`boolean | choice | score | box`) in a single calibrated pass with explicit per-question `refusal`.",
      effect: "use",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["context", "questions"]),
      invoke: ({ input }) =>
        Effect.sync(() => {
          const context = typeof input["context"] === "string" ? input["context"] : ""
          const rawQuestions = Array.isArray(input["questions"]) ? input["questions"] : []
          const contextBytes = Buffer.byteLength(context.trim(), "utf8")
          if (
            !admitDecideBatch({
              questionCount: rawQuestions.length,
              contextBytes
            })
          ) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message:
                "openagents.model.decide requires non-empty 'context' (<= 256 KiB) and 1..25 'questions'."
            })
          }

          const parsedQuestions: Array<DecideQuestionSpec> = rawQuestions.map((raw, idx) => {
            const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
            const id = typeof rec["id"] === "string" ? rec["id"].trim() : ""
            const prompt = typeof rec["prompt"] === "string" ? rec["prompt"].trim() : ""
            const kind = rec["kind"]
            if (id.length === 0 || prompt.length === 0) {
              throw new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: `Question at index ${idx} requires non-empty 'id' and 'prompt'.`
              })
            }
            if (kind === "boolean") {
              return {
                id,
                kind: "boolean",
                prompt,
                ...(Array.isArray(rec["positive_signals"])
                  ? {
                      positive_signals: rec["positive_signals"].filter(
                        (s): s is string => typeof s === "string"
                      )
                    }
                  : {}),
                ...(Array.isArray(rec["negative_signals"])
                  ? {
                      negative_signals: rec["negative_signals"].filter(
                        (s): s is string => typeof s === "string"
                      )
                    }
                  : {})
              }
            }
            if (kind === "choice") {
              const options = Array.isArray(rec["options"])
                ? rec["options"].filter((s): s is string => typeof s === "string" && s.trim().length > 0)
                : []
              if (options.length < 2) {
                throw new ActionInvokeError({
                  status: 400,
                  code: "invalid_input",
                  message: `Choice question '${id}' requires at least 2 options.`
                })
              }
              return { id, kind: "choice", prompt, options }
            }
            if (kind === "score") {
              return {
                id,
                kind: "score",
                prompt,
                ...(typeof rec["min"] === "number" ? { min: rec["min"] } : {}),
                ...(typeof rec["max"] === "number" ? { max: rec["max"] } : {})
              }
            }
            if (kind === "box") {
              return { id, kind: "box", prompt }
            }
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: `Question '${id}' has unsupported kind '${String(kind)}'; expected boolean | choice | score | box.`
            })
          })

          const evidence =
            input["evidence"] && typeof input["evidence"] === "object" && !Array.isArray(input["evidence"])
              ? (input["evidence"] as Record<string, unknown>)
              : undefined

          const answers = evaluateCalibratedDecideBatch({
            context,
            evidence,
            questions: parsedQuestions
          })
          return {
            engine: "openagents-systemone-calibrated-v1",
            question_count: answers.length,
            refused_count: answers.filter((a) => a.refused).length,
            answers
          }
        })
    }
  ]

  actionInvoke.registerActions(specs)

  return {
    invokeFunctionById,
    listActiveSchedulesSync: () =>
      Array.from(schedules.values()).map((s) => ({
        scheduleId: s.scheduleId,
        scope: s.scope,
        scopeId: s.scopeId,
        ownerAccountId: s.ownerAccountId ?? "acct_substrate_scheduler",
        name: s.name,
        rrule: s.rrule,
        timezone: s.timezone,
        paused: s.paused,
        fireCount: s.fireCount,
        lastFiredAtMs: s.lastFiredAtMs,
        createdAtMs: s.createdAtMs
      }))
  }
}

export class WorkspaceFunctionService extends Context.Service<
  WorkspaceFunctionService,
  WorkspaceFunctionServiceApi
>()("openagents/server/WorkspaceFunctionService") {
  static readonly makeMemory = makeWorkspaceFunctionServiceImpl

  static readonly layerFromEnv = Layer.effect(
    WorkspaceFunctionService,
    Effect.gen(function*() {
      const actionInvoke = yield* ActionInvokeService
      const workloadGovernance = yield* WorkloadGovernanceService
      const autonomousSubstrate = yield* AutonomousSubstrateService
      return makeWorkspaceFunctionServiceImpl({
        actionInvoke,
        workloadGovernance,
        autonomousSubstrate
      })
    })
  )
}
