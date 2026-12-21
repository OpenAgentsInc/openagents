/**
 * Layer 2/3 — Confined Deterministic Multi-Agent Workflow Execution Engine (#14767).
 *
 * Runs JavaScript/TypeScript workflow scripts inside a confined `node:vm` context
 * (`codeGeneration: { strings: false, wasm: false }`, zero `process`/`require`/`fs`/
 * `child_process`/`fetch` globals, VM-realm closure wrappers preventing host prototype
 * escapes) exposing strictly 4 primitives + safe built-ins + structured `log`:
 * - `agent(spec)` — scoped subagent delegation with journal replay & budget checks
 * - `parallel(steps, { concurrency?, staggerMs? })` — bounded fan-out with prefix-cache stagger
 * - `pipeline(steps, initialInput?)` — staged sequential execution
 * - `phase(name, fn)` — named progress milestones streamed to TUI & headless NDJSON
 */
import { AsyncLocalStorage } from "node:async_hooks"
import * as nodeModule from "node:module"
import vm from "node:vm"
import * as Effect from "effect/Effect"
import * as FiberSet from "effect/FiberSet"
import type {
  SubagentIsolation,
  SubagentReasoningEffortArg,
  SubagentType
} from "../chat/subagent.ts"
import {
  appendWorkflowJournalRecord,
  computeInputDigest,
  computeScriptSha256,
  generateWorkflowRunId,
  loadWorkflowReplayState,
  makeReplayCacheKey,
  resolveWorkflowJournalPath,
  type WorkflowBudget,
  type WorkflowBudgetReason,
  type WorkflowJournalAgentStep,
  type WorkflowRunStatus
} from "./journal.ts"

export const DEFAULT_WORKFLOW_CONCURRENCY = 4
export const MAX_WORKFLOW_CONCURRENCY = 32
export const MAX_WORKFLOW_STAGGER_MS = 30_000
const DEFAULT_SYNC_VM_TIMEOUT_MS = 5_000
const MAX_WORKFLOW_LOG_LINES = 200
const MAX_WORKFLOW_OUTPUT_CHARS = 32_000
const CODE_FENCE_RE = /^\s*```(?:javascript|js|typescript|ts)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i

export interface WorkflowPhaseProgressEvent {
  readonly runId: string
  readonly phase: string
  readonly status: "started" | "completed" | "failed" | "budget_exhausted"
  readonly durationMs?: number | undefined
}

export function formatWorkflowPhaseProgressDetail(event: WorkflowPhaseProgressEvent): string {
  const durationPart = event.durationMs !== undefined ? ` ${event.durationMs}ms` : ""
  return `phase:${event.phase} [${event.status}]${durationPart} (run ${event.runId})`
}

const WORKFLOW_PHASE_PROGRESS_RE =
  /^phase:(.+?) \[(started|completed|failed|budget_exhausted)\](?: (\d+)ms)? \(run ([^)]+)\)$/

export function parseWorkflowPhaseProgressDetail(
  detail: string
): WorkflowPhaseProgressEvent | undefined {
  const match = WORKFLOW_PHASE_PROGRESS_RE.exec(detail.trim())
  if (!match) return undefined
  const phase = match[1]
  const status = match[2] as WorkflowPhaseProgressEvent["status"] | undefined
  const rawMs = match[3]
  const runId = match[4]
  if (!phase || !status || !runId) return undefined
  const durationMs = rawMs !== undefined ? Number.parseInt(rawMs, 10) : undefined
  return {
    runId,
    phase,
    status,
    ...(durationMs !== undefined && Number.isFinite(durationMs) ? { durationMs } : {})
  }
}

export interface WorkflowAgentSpec {
  readonly key?: string | undefined
  readonly id?: string | undefined
  readonly description?: string | undefined
  readonly prompt: string
  readonly input?: unknown
  readonly subagentType?: SubagentType | undefined
  readonly subagent_type?: SubagentType | undefined
  readonly model?: string | undefined
  readonly reasoningEffort?: SubagentReasoningEffortArg | undefined
  readonly reasoning_effort?: SubagentReasoningEffortArg | undefined
  readonly maxTurns?: number | undefined
  readonly max_turns?: number | undefined
  readonly isolation?: SubagentIsolation | undefined
  readonly worktree?: boolean | undefined
  readonly forkTurns?: number | undefined
  readonly fork_turns?: number | undefined
  readonly allowFailure?: boolean | undefined
}

export interface NormalizedWorkflowAgentSpec {
  readonly stepKey: string
  readonly description: string
  readonly prompt: string
  readonly input?: unknown
  readonly subagentType: SubagentType
  readonly model?: string | undefined
  readonly reasoningEffort?: SubagentReasoningEffortArg | undefined
  readonly maxTurns?: number | undefined
  readonly isolation?: SubagentIsolation | undefined
  readonly forkTurns?: number | undefined
  readonly allowFailure: boolean
  readonly phase?: string | undefined
}

export interface WorkflowAgentStepOutcome {
  readonly ok: boolean
  readonly output: string
  readonly error?: string | undefined
  readonly tokensUsed: number
  readonly estimatedCostUsd?: number | undefined
  readonly durationMs?: number | undefined
  readonly mutated?: boolean | undefined
  readonly model?: string | undefined
}

export interface WorkflowAgentStepResult {
  readonly ok: boolean
  readonly stepKey: string
  readonly inputDigest: string
  readonly output: string
  readonly error?: string | undefined
  readonly replayed: boolean
  readonly tokensUsed: number
  readonly estimatedCostUsd: number
  readonly durationMs: number
  readonly mutated: boolean
}

export interface WorkflowRunRequest {
  readonly script: string
  readonly label?: string | undefined
  readonly input?: unknown
  readonly runId?: string | undefined
  readonly resumeRunId?: string | undefined
  readonly forceNewRun?: boolean | undefined
  readonly budget?: WorkflowBudget | undefined
  readonly workflowsDir?: string | undefined
  readonly homeDir?: string | undefined
}

export interface WorkflowRunDeps {
  readonly runAgentStep: (
    spec: NormalizedWorkflowAgentSpec,
    hooks: {
      readonly signal: AbortSignal
      readonly onProgress?: ((detail: string) => void) | undefined
    }
  ) => Effect.Effect<WorkflowAgentStepOutcome>
  readonly signal?: AbortSignal | undefined
  readonly onProgress?: ((detail: string) => void) | undefined
  readonly onPhaseEvent?: ((event: WorkflowPhaseProgressEvent) => void) | undefined
  readonly estimateCostUsd?: ((tokensUsed: number, model?: string) => number) | undefined
}

export interface WorkflowBudgetExhaustedInfo {
  readonly reason: WorkflowBudgetReason
  readonly limit: number
  readonly tokensUsed: number
  readonly estimatedCostUsd: number
  readonly elapsedMs: number
  readonly stepKey?: string | undefined
}

export interface WorkflowRunResult {
  readonly ok: boolean
  readonly status: WorkflowRunStatus
  readonly runId: string
  readonly journalPath: string
  readonly scriptSha256: string
  readonly resumed: boolean
  readonly value?: unknown
  readonly output: string
  readonly error?: string | undefined
  readonly phases: ReadonlyArray<string>
  readonly stepsExecuted: number
  readonly stepsReplayed: number
  readonly totalTokensUsed: number
  readonly totalEstimatedCostUsd: number
  readonly durationMs: number
  readonly mutated: boolean
  readonly logs: ReadonlyArray<string>
  readonly budgetExhausted?: WorkflowBudgetExhaustedInfo | undefined
}

const VALID_SUBAGENT_TYPES = new Set<SubagentType>([
  "general",
  "explore",
  "plan",
  "fork",
  "verify",
  "past_chat"
])

export function estimateWorkflowStepCostUsd(tokensUsed: number, model?: string): number {
  const safeTokens = Math.max(0, Number.isFinite(tokensUsed) ? tokensUsed : 0)
  if (safeTokens === 0) return 0
  const lower = (model ?? "").toLowerCase()
  let blendedPerMillion = 5.0
  if (lower.includes("opus") || lower.includes("pro") || lower.includes("carbon")) {
    blendedPerMillion = 15.0
  } else if (lower.includes("flash") || lower.includes("mini") || lower.includes("haiku")) {
    blendedPerMillion = 1.25
  } else if (lower.startsWith("local/") || lower.includes("pq4a")) {
    blendedPerMillion = 0.35
  }
  const usd = (safeTokens / 1_000_000) * blendedPerMillion
  return Math.round(usd * 1_000_000_000) / 1_000_000_000
}

export function parseSubagentResultOutput(rawContent: string): {
  readonly output: string
  readonly tokensUsed: number
  readonly model?: string | undefined
  readonly subagentType?: string | undefined
} {
  const match = /^<subagent_result\b([^>]*)>\r?\n([\s\S]*?)\r?\n<\/subagent_result>\s*$/.exec(
    rawContent.trim()
  )
  if (!match) {
    return { output: rawContent, tokensUsed: 0 }
  }
  const attrs = match[1] ?? ""
  const inner = (match[2] ?? "").trim()
  const tokensMatch = /\btokens="(\d+)"/.exec(attrs)
  const modelMatch = /\bmodel="([^"]*)"/.exec(attrs)
  const typeMatch = /\btype="([^"]*)"/.exec(attrs)
  const tokensUsed = tokensMatch?.[1] ? Number.parseInt(tokensMatch[1], 10) : 0
  return {
    output: inner,
    tokensUsed: Number.isFinite(tokensUsed) ? tokensUsed : 0,
    ...(modelMatch?.[1] ? { model: modelMatch[1] } : {}),
    ...(typeMatch?.[1] ? { subagentType: typeMatch[1] } : {})
  }
}

class WorkflowBudgetExhaustedError extends Error {
  readonly info: WorkflowBudgetExhaustedInfo
  constructor(info: WorkflowBudgetExhaustedInfo) {
    super(
      `Workflow budget exhausted (${info.reason}: limit=${info.limit}, tokens=${info.tokensUsed}, cost=$${info.estimatedCostUsd.toFixed(6)}, elapsed=${info.elapsedMs}ms).`
    )
    this.name = "WorkflowBudgetExhaustedError"
    this.info = info
  }
}

class WorkflowAbortedError extends Error {
  constructor(message = "Workflow execution aborted.") {
    super(message)
    this.name = "WorkflowAbortedError"
  }
}

interface ScopeContext {
  readonly scopePath: string
  readonly phase?: string | undefined
  agentSeq: number
  parallelSeq: number
  pipelineSeq: number
}

function createScope(scopePath: string, phase?: string): ScopeContext {
  return {
    scopePath,
    ...(phase !== undefined ? { phase } : {}),
    agentSeq: 0,
    parallelSeq: 0,
    pipelineSeq: 0
  }
}

function sanitizeScopeSegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._-]+/g, "_")
  return cleaned.length > 0 ? cleaned.slice(0, 64) : "unnamed"
}

function unwrapCodeFence(script: string): string {
  const m = CODE_FENCE_RE.exec(script)
  return (m?.[1] ?? script).trim()
}

function stripTypeScriptCrossRuntime(wrapped: string): string | undefined {
  const maybeNodeStrip = (
    nodeModule as {
      readonly stripTypeScriptTypes?:
        | ((code: string, options?: { readonly mode?: "strip" | "transform" }) => string)
        | undefined
    }
  ).stripTypeScriptTypes
  if (typeof maybeNodeStrip === "function") {
    return maybeNodeStrip(wrapped, { mode: "strip" })
  }
  const maybeBun = (
    globalThis as {
      readonly Bun?: {
        readonly Transpiler?: new (opts: { readonly loader: "ts" }) => {
          readonly transformSync: (code: string) => string
        }
      }
    }
  ).Bun
  if (typeof maybeBun?.Transpiler === "function") {
    return new maybeBun.Transpiler({ loader: "ts" }).transformSync(wrapped)
  }
  return undefined
}

function compileConfinedWorkflowScript(rawScript: string): vm.Script {
  const body = unwrapCodeFence(rawScript)
  const wrapped = `async function __psionicWorkflowMain() {\n${body}\n}\n__psionicWorkflowMain()`
  try {
    return new vm.Script(wrapped, { filename: "psionic-workflow.js" })
  } catch (jsErr) {
    if (!(jsErr instanceof SyntaxError)) {
      throw jsErr
    }
    const stripped = stripTypeScriptCrossRuntime(wrapped)
    if (stripped === undefined) {
      throw jsErr
    }
    return new vm.Script(stripped, { filename: "psionic-workflow.ts" })
  }
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  if (signal.aborted) return Promise.reject(new WorkflowAbortedError())
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new WorkflowAbortedError())
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

function formatResultOutput(value: unknown): string {
  if (value === undefined) return ""
  if (typeof value === "string") {
    return value.length > MAX_WORKFLOW_OUTPUT_CHARS
      ? `${value.slice(0, MAX_WORKFLOW_OUTPUT_CHARS)}\n…[truncated]`
      : value
  }
  try {
    const json = JSON.stringify(value, null, 2) ?? String(value)
    return json.length > MAX_WORKFLOW_OUTPUT_CHARS
      ? `${json.slice(0, MAX_WORKFLOW_OUTPUT_CHARS)}\n…[truncated]`
      : json
  } catch {
    return String(value)
  }
}

function safeJsonClone(value: unknown): unknown {
  if (value === undefined) return undefined
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return String(value)
  }
}

function formatPipelineStageInput(value: unknown): string {
  if (value === undefined || value === null) return ""
  if (typeof value === "string") return value
  if (
    typeof value === "object" &&
    "output" in value &&
    typeof (value as { readonly output?: unknown }).output === "string"
  ) {
    return (value as { readonly output: string }).output
  }
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

const VM_BOOTSTRAP_SOURCE = `(() => {
  const bridge = globalThis.__psionicWorkflowBridge;
  delete globalThis.__psionicWorkflowBridge;

  const toVmError = (err) => {
    const msg = err && typeof err === "object" && "message" in err ? String(err.message) : String(err);
    const out = new Error(msg);
    if (err && typeof err === "object" && typeof err.name === "string") {
      out.name = err.name;
    }
    return out;
  };

  const wrapJsonPromise = (hostPromise) =>
    new Promise((resolve, reject) => {
      hostPromise.then(
        (jsonStr) => {
          try {
            resolve(jsonStr === undefined ? undefined : JSON.parse(jsonStr));
          } catch (e) {
            reject(toVmError(e));
          }
        },
        (err) => reject(toVmError(err))
      );
    });

  const wrapValuePromise = (hostPromise) =>
    new Promise((resolve, reject) => {
      hostPromise.then(
        (val) => resolve(val),
        (err) => reject(toVmError(err))
      );
    });

  const agent = (spec) => {
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
      return Promise.reject(new TypeError("agent(spec) requires a specification object with a 'prompt' string."));
    }
    let serialized;
    try {
      serialized = JSON.stringify(spec);
    } catch (e) {
      return Promise.reject(toVmError(e));
    }
    return wrapJsonPromise(bridge.agent(serialized));
  };

  const parallel = (steps, options) => {
    if (!Array.isArray(steps)) {
      return Promise.reject(new TypeError("parallel(steps, options?) requires an array of step functions or agent specs."));
    }
    const thunks = steps.map((step) => {
      if (typeof step === "function") {
        return () => step();
      }
      if (step && typeof step === "object" && !Array.isArray(step)) {
        return () => agent(step);
      }
      throw new TypeError("Each entry in parallel(steps) must be a function () => Promise<T> or an agent spec object.");
    });
    let optsJson = "{}";
    if (options !== undefined && options !== null) {
      try {
        optsJson = JSON.stringify(options);
      } catch (e) {
        return Promise.reject(toVmError(e));
      }
    }
    return wrapValuePromise(bridge.parallel(thunks, optsJson));
  };

  const pipeline = (steps, initialInput) => {
    if (!Array.isArray(steps)) {
      return Promise.reject(new TypeError("pipeline(steps, initialInput?) requires an array of stage functions or agent specs."));
    }
    const stages = steps.map((step) => {
      if (typeof step === "function") {
        return (prev, idx) => step(prev, idx);
      }
      if (step && typeof step === "object" && !Array.isArray(step)) {
        return (prev) => {
          const prevText =
            prev === undefined || prev === null
              ? ""
              : typeof prev === "string"
                ? prev
                : typeof prev === "object" && typeof prev.output === "string"
                  ? prev.output
                  : JSON.stringify(prev, null, 2);
          const mergedPrompt =
            prevText.length > 0
              ? String(step.prompt ?? "") + "\\n\\n<previous_stage_output>\\n" + prevText + "\\n</previous_stage_output>"
              : String(step.prompt ?? "");
          return agent(Object.assign({}, step, { prompt: mergedPrompt, input: prev }));
        };
      }
      throw new TypeError("Each entry in pipeline(steps) must be a function (prev) => Promise<T> or an agent spec object.");
    });
    return wrapValuePromise(bridge.pipeline(stages, initialInput));
  };

  const phase = (name, fn) => {
    if (typeof name !== "string" || name.trim().length === 0) {
      return Promise.reject(new TypeError("phase(name, fn) requires a non-empty phase name."));
    }
    if (typeof fn !== "function") {
      return Promise.reject(new TypeError("phase(name, fn) requires a function."));
    }
    return wrapValuePromise(bridge.phase(name, () => fn()));
  };

  const log = (...args) => {
    const parts = args.map((a) => {
      if (typeof a === "string") return a;
      try {
        return JSON.stringify(a);
      } catch {
        return String(a);
      }
    });
    bridge.log(parts.join(" "));
  };

  const structuredClone = (val) => (val === undefined ? undefined : JSON.parse(JSON.stringify(val)));
  const input = bridge.inputJson !== undefined ? JSON.parse(bridge.inputJson) : undefined;

  Object.defineProperties(globalThis, {
    agent: { value: agent, writable: false, enumerable: true, configurable: false },
    parallel: { value: parallel, writable: false, enumerable: true, configurable: false },
    pipeline: { value: pipeline, writable: false, enumerable: true, configurable: false },
    phase: { value: phase, writable: false, enumerable: true, configurable: false },
    log: { value: log, writable: false, enumerable: true, configurable: false },
    input: { value: input, writable: false, enumerable: true, configurable: false },
    structuredClone: { value: structuredClone, writable: false, enumerable: true, configurable: false }
  });
})();`

const VM_BOOTSTRAP_SCRIPT = new vm.Script(VM_BOOTSTRAP_SOURCE, {
  filename: "psionic-workflow-bootstrap.js"
})

function sanitizeBudget(budget?: WorkflowBudget): WorkflowBudget {
  if (!budget) return {}
  const maxTokens =
    budget.maxTokens !== undefined && Number.isFinite(budget.maxTokens) && budget.maxTokens > 0
      ? Math.floor(budget.maxTokens)
      : undefined
  const maxBudgetUsd =
    budget.maxBudgetUsd !== undefined &&
    Number.isFinite(budget.maxBudgetUsd) &&
    budget.maxBudgetUsd > 0
      ? budget.maxBudgetUsd
      : undefined
  const maxWallClockMs =
    budget.maxWallClockMs !== undefined &&
    Number.isFinite(budget.maxWallClockMs) &&
    budget.maxWallClockMs > 0
      ? Math.floor(budget.maxWallClockMs)
      : undefined
  return {
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(maxBudgetUsd !== undefined ? { maxBudgetUsd } : {}),
    ...(maxWallClockMs !== undefined ? { maxWallClockMs } : {})
  }
}

/**
 * Execute a deterministic, replayable multi-agent workflow script inside a confined `node:vm`
 * sandbox with append-only `journal.jsonl` persistence and hard budget ceilings.
 */
export function runWorkflowScript(
  request: WorkflowRunRequest,
  deps: WorkflowRunDeps
): Effect.Effect<WorkflowRunResult> {
  return Effect.scoped(
    Effect.gen(function* () {
      const runStepPromise = yield* FiberSet.makeRuntimePromise()
      return yield* Effect.promise(async (): Promise<WorkflowRunResult> => {
        const startedAtMs = Date.now()
        const startedAtIso = new Date(startedAtMs).toISOString()
        const script = request.script
        const scriptSha256 = computeScriptSha256(script)
        const budget = sanitizeBudget(request.budget)
        const storageOpts = {
          workflowsDir: request.workflowsDir,
          homeDir: request.homeDir
        }

        const wantsResume =
          typeof request.resumeRunId === "string" &&
          request.resumeRunId.trim().length > 0 &&
          request.forceNewRun !== true

        let runId: string
        let journalPath: string
        let resumed = false
        let replayTable: ReadonlyMap<string, WorkflowJournalAgentStep> = new Map()

        if (wantsResume) {
          const loaded = loadWorkflowReplayState({
            resumeRunId: request.resumeRunId!.trim(),
            script,
            workflowsDir: request.workflowsDir,
            homeDir: request.homeDir
          })
          if (!loaded.ok) {
            return {
              ok: false,
              status: "failed",
              runId: request.resumeRunId!.trim(),
              journalPath: (() => {
                try {
                  return resolveWorkflowJournalPath(request.resumeRunId!.trim(), storageOpts)
                } catch {
                  return ""
                }
              })(),
              scriptSha256,
              resumed: false,
              output: "",
              error: loaded.error,
              phases: [],
              stepsExecuted: 0,
              stepsReplayed: 0,
              totalTokensUsed: 0,
              totalEstimatedCostUsd: 0,
              durationMs: Date.now() - startedAtMs,
              mutated: false,
              logs: []
            }
          }
          runId = loaded.state.runId
          journalPath = loaded.state.journalPath
          replayTable = loaded.state.completedSteps
          resumed = true
        } else {
          runId = request.runId?.trim() || generateWorkflowRunId()
          journalPath = resolveWorkflowJournalPath(runId, storageOpts)
        }

        // Compile script BEFORE creating/appending run_start if syntax is broken?
        // Compiling first fails fast with clean diagnostics while still journaling failures cleanly.
        let compiledScript: vm.Script
        try {
          compiledScript = compileConfinedWorkflowScript(script)
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err)
          return {
            ok: false,
            status: "failed",
            runId,
            journalPath,
            scriptSha256,
            resumed,
            output: "",
            error: `Workflow script syntax error: ${detail}`,
            phases: [],
            stepsExecuted: 0,
            stepsReplayed: 0,
            totalTokensUsed: 0,
            totalEstimatedCostUsd: 0,
            durationMs: Date.now() - startedAtMs,
            mutated: false,
            logs: []
          }
        }

        appendWorkflowJournalRecord(journalPath, {
          type: "run_start",
          runId,
          scriptSha256,
          startedAt: startedAtIso,
          budget,
          ...(request.label ? { label: request.label } : {}),
          ...(resumed ? { resumed: true } : {})
        })

        const workflowAbort = new AbortController()
        const onParentAbort = (): void => {
          workflowAbort.abort()
        }
        if (deps.signal) {
          if (deps.signal.aborted) {
            workflowAbort.abort()
          } else {
            deps.signal.addEventListener("abort", onParentAbort, { once: true })
          }
        }

        const phases: Array<string> = []
        const logs: Array<string> = []
        let stepsExecuted = 0
        let stepsReplayed = 0
        let totalTokensUsed = 0
        let totalEstimatedCostUsd = 0
        let anyMutated = false
        let budgetExhaustedInfo: WorkflowBudgetExhaustedInfo | undefined

        const recordBudgetExhausted = (
          reason: WorkflowBudgetReason,
          limit: number,
          stepKey?: string
        ): WorkflowBudgetExhaustedInfo => {
          if (budgetExhaustedInfo) return budgetExhaustedInfo
          const info: WorkflowBudgetExhaustedInfo = {
            reason,
            limit,
            tokensUsed: totalTokensUsed,
            estimatedCostUsd: Math.round(totalEstimatedCostUsd * 1_000_000_000) / 1_000_000_000,
            elapsedMs: Date.now() - startedAtMs,
            ...(stepKey !== undefined ? { stepKey } : {})
          }
          budgetExhaustedInfo = info
          appendWorkflowJournalRecord(journalPath, {
            type: "budget_exhausted",
            runId,
            reason: info.reason,
            tokensUsed: info.tokensUsed,
            estimatedCostUsd: info.estimatedCostUsd,
            elapsedMs: info.elapsedMs,
            limit: info.limit,
            ...(info.stepKey !== undefined ? { stepKey: info.stepKey } : {}),
            timestamp: new Date().toISOString()
          })
          deps.onProgress?.(
            `budget_exhausted (${info.reason}: tokens=${info.tokensUsed}, cost=$${info.estimatedCostUsd.toFixed(4)})`
          )
          return info
        }

        const checkPreSpawnBudget = (stepKey: string): void => {
          if (budgetExhaustedInfo) {
            throw new WorkflowBudgetExhaustedError(budgetExhaustedInfo)
          }
          const elapsedMs = Date.now() - startedAtMs
          if (budget.maxWallClockMs !== undefined && elapsedMs >= budget.maxWallClockMs) {
            throw new WorkflowBudgetExhaustedError(
              recordBudgetExhausted("max_wall_clock_ms", budget.maxWallClockMs, stepKey)
            )
          }
          if (budget.maxTokens !== undefined && totalTokensUsed >= budget.maxTokens) {
            throw new WorkflowBudgetExhaustedError(
              recordBudgetExhausted("max_tokens", budget.maxTokens, stepKey)
            )
          }
          if (budget.maxBudgetUsd !== undefined && totalEstimatedCostUsd >= budget.maxBudgetUsd) {
            throw new WorkflowBudgetExhaustedError(
              recordBudgetExhausted("max_budget_usd", budget.maxBudgetUsd, stepKey)
            )
          }
        }

        let wallClockTimer: ReturnType<typeof setTimeout> | undefined
        if (budget.maxWallClockMs !== undefined) {
          const capMs = budget.maxWallClockMs
          wallClockTimer = setTimeout(() => {
            recordBudgetExhausted("max_wall_clock_ms", capMs)
            workflowAbort.abort()
          }, capMs)
          wallClockTimer.unref?.()
        }

        const scopeAls = new AsyncLocalStorage<ScopeContext>()
        const rootScope = createScope("root")

        const currentScope = (): ScopeContext => scopeAls.getStore() ?? rootScope

        const emitPhaseProgress = (event: WorkflowPhaseProgressEvent): void => {
          deps.onPhaseEvent?.(event)
          deps.onProgress?.(formatWorkflowPhaseProgressDetail(event))
        }

        const executeAgentPrimitive = async (serializedSpec: string): Promise<string> => {
          let parsed: WorkflowAgentSpec
          try {
            parsed = JSON.parse(serializedSpec) as WorkflowAgentSpec
          } catch (err) {
            throw new TypeError(
              `Invalid agent(spec) payload: ${err instanceof Error ? err.message : String(err)}`
            )
          }
          if (!parsed || typeof parsed.prompt !== "string" || parsed.prompt.trim().length === 0) {
            throw new TypeError("agent(spec) requires a non-empty 'prompt' string.")
          }

          const scope = currentScope()
          const explicitKey = (parsed.key ?? parsed.id)?.trim()
          const stepIndex = scope.agentSeq
          scope.agentSeq += 1
          const stepKey =
            explicitKey && explicitKey.length > 0
              ? explicitKey
              : `${scope.scopePath}/agent_${stepIndex}`

          const rawType = parsed.subagentType ?? parsed.subagent_type ?? "general"
          const subagentType: SubagentType = VALID_SUBAGENT_TYPES.has(rawType) ? rawType : "general"
          const reasoningEffort = parsed.reasoningEffort ?? parsed.reasoning_effort
          const maxTurns = parsed.maxTurns ?? parsed.max_turns
          const isolation: SubagentIsolation | undefined =
            parsed.isolation === "worktree" || parsed.worktree === true ? "worktree" : undefined
          const forkTurns = parsed.forkTurns ?? parsed.fork_turns
          const description =
            parsed.description?.trim() ||
            explicitKey ||
            parsed.prompt.replace(/\s+/g, " ").trim().slice(0, 48)

          const inputDigest = computeInputDigest({
            prompt: parsed.prompt,
            input: parsed.input,
            subagentType,
            model: parsed.model,
            reasoningEffort,
            isolation,
            maxTurns,
            forkTurns
          })

          // 1. Deterministic replay check BEFORE budget check & model spawn (0 duplicate model calls!)
          const cacheKey = makeReplayCacheKey(stepKey, inputDigest)
          const cached = replayTable.get(cacheKey)
          if (cached) {
            stepsReplayed += 1
            appendWorkflowJournalRecord(journalPath, {
              type: "agent_step",
              runId,
              stepKey,
              inputDigest,
              status: "replayed",
              output: cached.output,
              tokensUsed: 0,
              estimatedCostUsd: 0,
              durationMs: 0,
              ...(cached.mutated !== undefined ? { mutated: cached.mutated } : {}),
              ...(scope.phase !== undefined ? { phase: scope.phase } : {}),
              subagentType,
              ...(cached.model !== undefined ? { model: cached.model } : {}),
              timestamp: new Date().toISOString()
            })
            deps.onProgress?.(`replay ${stepKey} (cached from journal)`)
            const replayedResult: WorkflowAgentStepResult = {
              ok: true,
              stepKey,
              inputDigest,
              output: cached.output,
              replayed: true,
              tokensUsed: 0,
              estimatedCostUsd: 0,
              durationMs: 0,
              mutated: cached.mutated === true
            }
            return JSON.stringify(replayedResult)
          }

          // 2. Hard budget ceiling enforcement before spawning any live subagent
          checkPreSpawnBudget(stepKey)

          if (workflowAbort.signal.aborted) {
            if (budgetExhaustedInfo) {
              throw new WorkflowBudgetExhaustedError(budgetExhaustedInfo)
            }
            throw new WorkflowAbortedError()
          }

          // 3. Execute live scoped subagent step
          const stepStartMs = Date.now()
          const normalizedSpec: NormalizedWorkflowAgentSpec = {
            stepKey,
            description,
            prompt:
              parsed.input !== undefined
                ? `${parsed.prompt}\n\n<step_input>\n${formatPipelineStageInput(parsed.input)}\n</step_input>`
                : parsed.prompt,
            ...(parsed.input !== undefined ? { input: parsed.input } : {}),
            subagentType,
            ...(parsed.model !== undefined ? { model: parsed.model } : {}),
            ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
            ...(maxTurns !== undefined ? { maxTurns } : {}),
            ...(isolation !== undefined ? { isolation } : {}),
            ...(forkTurns !== undefined ? { forkTurns } : {}),
            allowFailure: parsed.allowFailure === true,
            ...(scope.phase !== undefined ? { phase: scope.phase } : {})
          }

          deps.onProgress?.(`step ${stepKey} (${subagentType}) running…`)

          const outcome = await runStepPromise(
            deps.runAgentStep(normalizedSpec, {
              signal: workflowAbort.signal,
              onProgress: (detail) => {
                deps.onProgress?.(`step ${stepKey} · ${detail}`)
              }
            })
          )

          const durationMs = outcome.durationMs ?? Date.now() - stepStartMs
          const tokensUsed = Math.max(
            0,
            Number.isFinite(outcome.tokensUsed) ? outcome.tokensUsed : 0
          )
          const resolvedModel = outcome.model ?? parsed.model
          const estimatedCostUsd =
            outcome.estimatedCostUsd !== undefined && Number.isFinite(outcome.estimatedCostUsd)
              ? Math.max(0, outcome.estimatedCostUsd)
              : deps.estimateCostUsd
                ? deps.estimateCostUsd(tokensUsed, resolvedModel)
                : estimateWorkflowStepCostUsd(tokensUsed, resolvedModel)
          const stepMutated = outcome.mutated === true

          stepsExecuted += 1
          totalTokensUsed += tokensUsed
          totalEstimatedCostUsd =
            Math.round((totalEstimatedCostUsd + estimatedCostUsd) * 1_000_000_000) / 1_000_000_000
          if (stepMutated) {
            anyMutated = true
          }

          appendWorkflowJournalRecord(journalPath, {
            type: "agent_step",
            runId,
            stepKey,
            inputDigest,
            status: outcome.ok ? "completed" : "failed",
            output: outcome.output,
            tokensUsed,
            estimatedCostUsd,
            durationMs,
            ...(outcome.error !== undefined ? { error: outcome.error } : {}),
            ...(stepMutated ? { mutated: true } : {}),
            ...(scope.phase !== undefined ? { phase: scope.phase } : {}),
            subagentType,
            ...(resolvedModel !== undefined ? { model: resolvedModel } : {}),
            timestamp: new Date().toISOString()
          })

          if (budgetExhaustedInfo) {
            throw new WorkflowBudgetExhaustedError(budgetExhaustedInfo)
          }

          if (!outcome.ok && !normalizedSpec.allowFailure) {
            throw new Error(outcome.error ?? `Workflow agent step '${stepKey}' failed.`)
          }

          const stepResult: WorkflowAgentStepResult = {
            ok: outcome.ok,
            stepKey,
            inputDigest,
            output: outcome.output,
            ...(outcome.error !== undefined ? { error: outcome.error } : {}),
            replayed: false,
            tokensUsed,
            estimatedCostUsd,
            durationMs,
            mutated: stepMutated
          }
          return JSON.stringify(stepResult)
        }

        const executeParallelPrimitive = async (
          thunks: ReadonlyArray<() => unknown>,
          optsJson: string
        ): Promise<Array<unknown>> => {
          if (thunks.length === 0) return []
          let parsedOpts: { readonly concurrency?: unknown; readonly staggerMs?: unknown } = {}
          try {
            const raw = JSON.parse(optsJson) as unknown
            if (raw && typeof raw === "object" && !Array.isArray(raw)) {
              parsedOpts = raw as { readonly concurrency?: unknown; readonly staggerMs?: unknown }
            }
          } catch {
            parsedOpts = {}
          }

          const concurrency = Math.max(
            1,
            Math.min(
              MAX_WORKFLOW_CONCURRENCY,
              typeof parsedOpts.concurrency === "number" && Number.isFinite(parsedOpts.concurrency)
                ? Math.floor(parsedOpts.concurrency)
                : DEFAULT_WORKFLOW_CONCURRENCY
            )
          )
          const staggerMs = Math.max(
            0,
            Math.min(
              MAX_WORKFLOW_STAGGER_MS,
              typeof parsedOpts.staggerMs === "number" && Number.isFinite(parsedOpts.staggerMs)
                ? Math.floor(parsedOpts.staggerMs)
                : 0
            )
          )

          const parent = currentScope()
          const parallelIdx = parent.parallelSeq
          parent.parallelSeq += 1

          const results = new Array<unknown>(thunks.length)
          let nextIdx = 0
          let nextAllowedLaunchAt = 0
          let firstError: unknown = undefined
          let hasError = false

          const worker = async (): Promise<void> => {
            while (true) {
              if (hasError || budgetExhaustedInfo || workflowAbort.signal.aborted) {
                return
              }
              const idx = nextIdx
              if (idx >= thunks.length) return
              nextIdx += 1

              // Prefix-cache stagger reservation: atomic slot allocation guarantees consecutive
              // sibling launches are spaced by at least `staggerMs` even when workers wake together.
              if (staggerMs > 0) {
                const now = Date.now()
                const slotAt = nextAllowedLaunchAt === 0 ? now : Math.max(now, nextAllowedLaunchAt)
                nextAllowedLaunchAt = slotAt + staggerMs
                const waitMs = slotAt - now
                if (waitMs > 0) {
                  try {
                    await abortableSleep(waitMs, workflowAbort.signal)
                  } catch (sleepErr) {
                    if (!hasError) {
                      hasError = true
                      firstError = budgetExhaustedInfo
                        ? new WorkflowBudgetExhaustedError(budgetExhaustedInfo)
                        : sleepErr
                    }
                    return
                  }
                }
              }

              if (hasError || budgetExhaustedInfo || workflowAbort.signal.aborted) {
                return
              }

              const itemScope = createScope(
                `${parent.scopePath}/parallel_${parallelIdx}[${idx}]`,
                parent.phase
              )
              try {
                const fn = thunks[idx]!
                results[idx] = await scopeAls.run(itemScope, async () => await fn())
              } catch (err) {
                if (!hasError || err instanceof WorkflowBudgetExhaustedError) {
                  hasError = true
                  firstError = err
                }
                return
              }
            }
          }

          const workerCount = Math.min(concurrency, thunks.length)
          await Promise.all(Array.from({ length: workerCount }, () => worker()))

          if (budgetExhaustedInfo) {
            throw new WorkflowBudgetExhaustedError(budgetExhaustedInfo)
          }
          if (hasError) {
            throw firstError
          }
          return results
        }

        const executePipelinePrimitive = async (
          stages: ReadonlyArray<(prev: unknown, index: number) => unknown>,
          initialInput: unknown
        ): Promise<unknown> => {
          const parent = currentScope()
          const pipeIdx = parent.pipelineSeq
          parent.pipelineSeq += 1

          let current = initialInput
          for (let i = 0; i < stages.length; i += 1) {
            if (budgetExhaustedInfo) {
              throw new WorkflowBudgetExhaustedError(budgetExhaustedInfo)
            }
            if (workflowAbort.signal.aborted) {
              throw new WorkflowAbortedError()
            }
            const stageScope = createScope(
              `${parent.scopePath}/pipeline_${pipeIdx}[${i}]`,
              parent.phase
            )
            const stageFn = stages[i]!
            current = await scopeAls.run(stageScope, async () => await stageFn(current, i))
          }
          return current
        }

        const executePhasePrimitive = async (
          rawName: string,
          fn: () => unknown
        ): Promise<unknown> => {
          const name = rawName.trim()
          const parent = currentScope()
          const phaseStartMs = Date.now()
          phases.push(name)
          appendWorkflowJournalRecord(journalPath, {
            type: "phase_start",
            runId,
            phase: name,
            timestamp: new Date(phaseStartMs).toISOString()
          })
          emitPhaseProgress({ runId, phase: name, status: "started" })

          const phaseScope = createScope(
            `${parent.scopePath}/phase:${sanitizeScopeSegment(name)}`,
            name
          )
          try {
            const value = await scopeAls.run(phaseScope, async () => await fn())
            const durationMs = Date.now() - phaseStartMs
            const status = budgetExhaustedInfo ? "budget_exhausted" : "completed"
            appendWorkflowJournalRecord(journalPath, {
              type: "phase_end",
              runId,
              phase: name,
              status,
              durationMs,
              timestamp: new Date().toISOString()
            })
            emitPhaseProgress({ runId, phase: name, status, durationMs })
            return value
          } catch (err) {
            const durationMs = Date.now() - phaseStartMs
            const isBudget =
              err instanceof WorkflowBudgetExhaustedError || budgetExhaustedInfo !== undefined
            const status = isBudget ? "budget_exhausted" : "failed"
            const errMsg = err instanceof Error ? err.message : String(err)
            appendWorkflowJournalRecord(journalPath, {
              type: "phase_end",
              runId,
              phase: name,
              status,
              durationMs,
              error: errMsg,
              timestamp: new Date().toISOString()
            })
            emitPhaseProgress({ runId, phase: name, status, durationMs })
            throw err
          }
        }

        const executeLogPrimitive = (line: string): void => {
          if (logs.length < MAX_WORKFLOW_LOG_LINES) {
            logs.push(line)
          }
          deps.onProgress?.(line.slice(0, 120))
        }

        let finalValue: unknown = undefined
        let finalStatus: WorkflowRunStatus = "completed"
        let finalError: string | undefined

        try {
          const sandbox = Object.create(null) as Record<string, unknown>
          const inputJson =
            request.input !== undefined ? JSON.stringify(safeJsonClone(request.input)) : undefined
          sandbox["__psionicWorkflowBridge"] = {
            agent: executeAgentPrimitive,
            parallel: executeParallelPrimitive,
            pipeline: executePipelinePrimitive,
            phase: executePhasePrimitive,
            log: executeLogPrimitive,
            inputJson
          }

          const vmContext = vm.createContext(sandbox, {
            name: `psionic-workflow:${runId}`,
            codeGeneration: { strings: false, wasm: false }
          })

          VM_BOOTSTRAP_SCRIPT.runInContext(vmContext, { timeout: 1_000 })

          const syncTimeoutMs =
            budget.maxWallClockMs !== undefined
              ? Math.max(50, Math.min(DEFAULT_SYNC_VM_TIMEOUT_MS, budget.maxWallClockMs))
              : DEFAULT_SYNC_VM_TIMEOUT_MS

          finalValue = await scopeAls.run(rootScope, async () => {
            const resultPromise = compiledScript.runInContext(vmContext, {
              timeout: syncTimeoutMs
            }) as Promise<unknown>
            return await resultPromise
          })

          // Post-run strict ceiling check if the last step pushed totals strictly above hard caps.
          if (!budgetExhaustedInfo) {
            if (budget.maxTokens !== undefined && totalTokensUsed > budget.maxTokens) {
              recordBudgetExhausted("max_tokens", budget.maxTokens)
            } else if (
              budget.maxBudgetUsd !== undefined &&
              totalEstimatedCostUsd > budget.maxBudgetUsd
            ) {
              recordBudgetExhausted("max_budget_usd", budget.maxBudgetUsd)
            }
          }

          if (budgetExhaustedInfo) {
            finalStatus = "budget_exhausted"
            finalError = new WorkflowBudgetExhaustedError(budgetExhaustedInfo).message
          } else {
            finalStatus = "completed"
          }
        } catch (err) {
          if (budgetExhaustedInfo || err instanceof WorkflowBudgetExhaustedError) {
            finalStatus = "budget_exhausted"
            const info =
              err instanceof WorkflowBudgetExhaustedError ? err.info : budgetExhaustedInfo!
            finalError = new WorkflowBudgetExhaustedError(info).message
          } else if (err instanceof WorkflowAbortedError || workflowAbort.signal.aborted) {
            finalStatus = "stopped"
            finalError = err instanceof Error ? err.message : "Workflow execution stopped."
          } else {
            finalStatus = "failed"
            finalError = err instanceof Error ? err.message : String(err)
          }
        } finally {
          if (wallClockTimer !== undefined) {
            clearTimeout(wallClockTimer)
            wallClockTimer = undefined
          }
          if (deps.signal) {
            deps.signal.removeEventListener("abort", onParentAbort)
          }
        }

        const durationMs = Date.now() - startedAtMs
        const clonedValue = safeJsonClone(finalValue)
        const formattedOutput = formatResultOutput(clonedValue)

        appendWorkflowJournalRecord(journalPath, {
          type: "run_end",
          runId,
          status: finalStatus,
          finishedAt: new Date().toISOString(),
          durationMs,
          totalTokensUsed,
          totalEstimatedCostUsd,
          stepsExecuted,
          stepsReplayed,
          ...(formattedOutput.length > 0 ? { output: formattedOutput } : {}),
          ...(finalError !== undefined ? { error: finalError } : {})
        })

        return {
          ok: finalStatus === "completed",
          status: finalStatus,
          runId,
          journalPath,
          scriptSha256,
          resumed,
          ...(clonedValue !== undefined ? { value: clonedValue } : {}),
          output: formattedOutput,
          ...(finalError !== undefined ? { error: finalError } : {}),
          phases,
          stepsExecuted,
          stepsReplayed,
          totalTokensUsed,
          totalEstimatedCostUsd,
          durationMs,
          mutated: anyMutated,
          logs,
          ...(budgetExhaustedInfo !== undefined ? { budgetExhausted: budgetExhaustedInfo } : {})
        }
      })
    })
  )
}
