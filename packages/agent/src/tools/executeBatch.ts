// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190/#14815 & PLG-03 #14930 consolidated V.Taint preflight, Tier>=3 hook guard & RollbackToolRegistry)
import vm from "node:vm"
import { Context, Data, Duration, Effect, Option, Schema } from "effect"
import { Tool } from "../engine/pluginContract.ts"
import type { ToolSpillBudget } from "../harness/systemPrompt.ts"
import type { OaHarnessDiagnostics } from "../harness/types.ts"
import type { ModWorkerSupervisor } from "../plugin/modWorker.ts"
import { rewriteDynamicImportExpressions } from "../plugin/vmHardening.ts"
import {
  createRollbackToolRegistry,
  formatRollbackReportBlock,
  type RollbackReport,
  type RollbackToolRegistry,
  type RollbackTransaction,
  type ToolCompensateFn
} from "../plugin/rollbackRegistry.ts"
import {
  BATCH_DISALLOWED_TOOL_NAMES,
  buildConsolidatedBatchPreflightCard,
  clampExecuteBatchTimeoutMs,
  classifyBatchError,
  computeSessionStoreBytes,
  createBatchSessionStore,
  createTaintValue,
  decodeAndCanonicalizeArgs,
  decodeBatchJsonOption,
  dryRunPreflightBatchProgram,
  EXECUTE_BATCH_DEFAULT_TIMEOUT_MS,
  EXECUTE_BATCH_MAX_TIMEOUT_MS,
  EXECUTE_BATCH_MAX_TOOL_CALLS,
  EXECUTE_BATCH_MIN_TIMEOUT_MS,
  EXECUTE_BATCH_PREFLIGHT_TIMEOUT_MS,
  EXECUTE_BATCH_TOOL_NAME,
  extractSpendFromArgsOrSpec,
  extractToolInputJsonSchema,
  findTopLevelDeoptMatchingHook,
  formatBatchSuccessText,
  hasTier3OrHigherMatchingHook,
  inferToolSpecReadOnly,
  isCodeModeEnvEnabled,
  isTaintedSymbol,
  isTaintedValue,
  parseInnerContentAsJson,
  preflightBatchScript,
  PreflightScopeExpansionError,
  resolveBatchHookTierRank,
  splitMcpNamespace,
  stripBatchTypeScriptSyntax,
  TAINT_SENTINEL,
  unwrapExecuteBatchRawInput,
  unwrapExecuteBatchRawJsonArgs,
  validateExecuteBatchCode,
  verifyLiveBatchCallWithinPreflightBounds,
  VM_HARDEN_REALM_SNIPPET,
  type BatchActiveHookDescriptor,
  type BatchConsolidatedApprovalDecision,
  type BatchConsolidatedPreflightApprover,
  type BatchHookTierSpec,
  type BatchPreflightCall,
  type BatchPreflightResult,
  type BatchPreflightValidationDecision,
  type BatchPreflightValidator,
  type BatchSessionStore,
  type BatchToolPricingHint,
  type ConsolidatedBatchPreflightCard,
  type StripBatchTypeScriptResult
} from "./executeBatchPreflight.ts"
import type {
  DynamicToolEntry,
  DynamicToolRegistryLike,
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "./workspace/types.ts"

export {
  BATCH_DISALLOWED_TOOL_NAMES,
  buildConsolidatedBatchPreflightCard,
  clampExecuteBatchTimeoutMs,
  createBatchSessionStore,
  createTaintValue,
  dryRunPreflightBatchProgram,
  EXECUTE_BATCH_DEFAULT_TIMEOUT_MS,
  EXECUTE_BATCH_MAX_TIMEOUT_MS,
  EXECUTE_BATCH_MAX_TOOL_CALLS,
  EXECUTE_BATCH_MIN_TIMEOUT_MS,
  EXECUTE_BATCH_PREFLIGHT_TIMEOUT_MS,
  EXECUTE_BATCH_TOOL_NAME,
  findTopLevelDeoptMatchingHook,
  hasTier3OrHigherMatchingHook,
  isCodeModeEnvEnabled,
  isTaintedSymbol,
  isTaintedValue,
  parseInnerContentAsJson,
  preflightBatchScript,
  PreflightScopeExpansionError,
  resolveBatchHookTierRank,
  splitMcpNamespace,
  stripBatchTypeScriptSyntax,
  TAINT_SENTINEL,
  validateExecuteBatchCode,
  type BatchActiveHookDescriptor,
  type BatchConsolidatedApprovalDecision,
  type BatchConsolidatedPreflightApprover,
  type BatchHookTierSpec,
  type BatchPreflightCall,
  type BatchPreflightResult,
  type BatchPreflightValidationDecision,
  type BatchPreflightValidator,
  type BatchSessionStore,
  type BatchToolPricingHint,
  type ConsolidatedBatchPreflightCard,
  type StripBatchTypeScriptResult
}

const runBatchBoundary = Effect.runPromiseWith(Context.empty())

export class ExecuteBatchToolError extends Data.TaggedError("ExecuteBatchToolError")<{
  readonly message: string
}> {}

export class BatchAdminHookDeoptError extends Data.TaggedError("BatchAdminHookDeoptError")<{
  readonly toolKey: string
  readonly hookId: string
  readonly hookTier: BatchHookTierSpec
  readonly requiresTopLevelTurn: boolean
  readonly message: string
}> {}

export const formatBatchAdminHookDeoptMessage = (
  toolKey: string,
  hook: BatchActiveHookDescriptor
): string =>
  `Refused (BatchAdminHookDeoptError): Inner tool '${toolKey}' matched active policy/admin hook '${hook.id}' (tier=${String(hook.tier)}) requiring top-level turn visibility. Invoke '${toolKey}' directly as a top-level tool call outside execute_batch.`

export interface BatchInnerPostToolUseEvent {
  readonly stepIndex: number
  readonly toolKey: string
  readonly toolName: string
  readonly namespace: string
  readonly args: unknown
  readonly rawArgs: string
  readonly result: Schema.Json
}

export interface BatchInnerPostToolUseResult {
  readonly updatedResult?: Schema.Json | undefined
  readonly additionalContext?: string | undefined
}

export interface BatchInnerPostToolUseFailureEvent {
  readonly stepIndex: number
  readonly toolKey: string
  readonly toolName: string
  readonly namespace: string
  readonly args: unknown
  readonly rawArgs: string
  readonly error: string
}

export interface BatchInnerPostToolUseFailureResult {
  readonly updatedError?: string | undefined
  readonly additionalContext?: string | undefined
}

export type BatchInnerPostToolUseCallback = (
  event: BatchInnerPostToolUseEvent
) =>
  | void
  | BatchInnerPostToolUseResult
  | Promise<void | BatchInnerPostToolUseResult>
  | Effect.Effect<void | BatchInnerPostToolUseResult, string>

export type BatchInnerPostToolUseFailureCallback = (
  event: BatchInnerPostToolUseFailureEvent
) =>
  | void
  | BatchInnerPostToolUseFailureResult
  | Promise<void | BatchInnerPostToolUseFailureResult>
  | Effect.Effect<void | BatchInnerPostToolUseFailureResult, string>

export const EXECUTE_BATCH_MAX_CHECKPOINTS = 64
export const EXECUTE_BATCH_MAX_SESSION_STORE_BYTES = 1_048_576
export const EXECUTE_BATCH_MAX_CONSECUTIVE_IDENTICAL_CALLS = 3
export const EXECUTE_BATCH_SEQUENTIAL_READ_WARN_THRESHOLD = 5
export const EXECUTE_BATCH_SPILL_THRESHOLD_CHARS = 12_000
export const EXECUTE_BATCH_SPILL_THRESHOLD_LINES = 600
const MAX_CAPTURED_BATCH_LOGS = 200

export const EXECUTE_BATCH_SPILL_BUDGET: ToolSpillBudget = {
  thresholdChars: EXECUTE_BATCH_SPILL_THRESHOLD_CHARS,
  thresholdLines: EXECUTE_BATCH_SPILL_THRESHOLD_LINES,
  targetChars: EXECUTE_BATCH_SPILL_THRESHOLD_CHARS,
  targetLines: 500
}

export const parseInnerToolOutputForCodeMode = (result: Tool.Result): Schema.Json => {
  if (result.output !== undefined) {
    return result.output as Schema.Json
  }
  const parts = Array.isArray(result.content) ? result.content : []
  const text = parts
    .flatMap((part) =>
      typeof part === "object" &&
      part !== null &&
      (part as { readonly type?: unknown }).type === "text" &&
      typeof (part as { readonly text?: unknown }).text === "string"
        ? [(part as { readonly text: string }).text]
        : []
    )
    .join("\n")
  if (text.trim().length === 0) return null
  return parseInnerContentAsJson(text)
}

export interface BatchCheckpoint {
  readonly label: string
  readonly summary?: unknown
  readonly toolCallsAtCheckpoint: number
}

export interface BatchProgramToolSpec {
  readonly name: string
  readonly namespace?: string | undefined
  readonly description: string
  readonly inputSchema: Record<string, unknown>
  readonly readOnly?: boolean | undefined
  readonly pricing?: BatchToolPricingHint | undefined
  readonly allowedHosts?: ReadonlyArray<string> | undefined
  readonly execute: (args: unknown) => Effect.Effect<Schema.Json, string>
  /**
   * Optional inner fast-path executor used ONLY when zero `Tier >= 3` (`Workspace`/`User`/`Admin`)
   * hooks match this tool (`#14930` admin-hook bypass prevention).
   */
  readonly fastPathExecute?: ((args: unknown) => Effect.Effect<Schema.Json, string>) | undefined
  /**
   * Explicit full `ToolPipeline` + hook-chain executor invoked whenever any `Tier >= 3` hook
   * matches this tool (falls back to `execute` when omitted).
   */
  readonly fullPipelineExecute?: ((args: unknown) => Effect.Effect<Schema.Json, string>) | undefined
  /**
   * Optional compensating undo handler invoked in strict LIFO reverse order if a subsequent
   * step in the batch fails (`RollbackToolRegistry`, `#14930`).
   */
  readonly compensate?: ToolCompensateFn<unknown, Schema.Json> | undefined
}

export interface ExecuteBatchProgramInput {
  readonly code: string
  readonly background?: unknown
  readonly timeoutMs?: number | undefined
  readonly cpuTimeoutMs?: number | undefined
  readonly maxToolCalls?: number | undefined
  readonly maxConsecutiveIdenticalCalls?: number | undefined
  readonly sessionStore?: BatchSessionStore | undefined
  readonly preflightValidator?: BatchPreflightValidator | undefined
  readonly preflightTimeoutMs?: number | undefined
  readonly enableConsolidatedPreflight?: boolean | undefined
  readonly consolidatedPreflightApprover?: BatchConsolidatedPreflightApprover | undefined
  readonly enforcePreflightScopeBounds?: boolean | undefined
  readonly activeHooks?: ReadonlyArray<BatchActiveHookDescriptor> | undefined
  readonly deoptOnTier3Hook?: boolean | undefined
  readonly onPostToolUse?: BatchInnerPostToolUseCallback | undefined
  readonly onPostToolUseFailure?: BatchInnerPostToolUseFailureCallback | undefined
  readonly sessionId?: string | undefined
  readonly rollbackRegistry?: RollbackToolRegistry | undefined
  readonly workspaceCheckpointDir?: string | undefined
  readonly modWorker?: ModWorkerSupervisor | undefined
  readonly tools: ReadonlyArray<BatchProgramToolSpec>
}

export type ExecuteBatchProgramOutcome =
  | {
      readonly ok: true
      readonly text: string
      readonly value: unknown
      readonly toolCallsCount: number
      readonly toolsInvoked: ReadonlyArray<string>
      readonly checkpoints: ReadonlyArray<BatchCheckpoint>
      readonly warnings: ReadonlyArray<string>
      readonly preflightCard?: ConsolidatedBatchPreflightCard | undefined
      readonly fullPipelineRoutedCalls?: ReadonlyArray<string> | undefined
    }
  | {
      readonly ok: false
      readonly text: string
      readonly errorKind: string
      readonly toolCallsCount: number
      readonly toolsInvoked: ReadonlyArray<string>
      readonly checkpoints: ReadonlyArray<BatchCheckpoint>
      readonly warnings: ReadonlyArray<string>
      readonly preflightCard?: ConsolidatedBatchPreflightCard | undefined
      readonly fullPipelineRoutedCalls?: ReadonlyArray<string> | undefined
      readonly rollbackReport?: RollbackReport | undefined
    }

const VM_BOOTSTRAP_SOURCE = `(function(scheduleHostCall, scheduleHostCheckpoint, hostLog, hostStore, hostLoad, specJson) {
  "use strict";
  ${VM_HARDEN_REALM_SNIPPET}
  const specList = jsonParse(specJson);
  const deliveryQueue = [];
  const makeUnknownProxy = (scopeLabel, target, knownNames) =>
    new ProxyCtor(target, {
      get(obj, prop) {
        if (typeof prop !== "string" || prop in obj || prop === "then") {
          return obj[prop];
        }
        return async () => {
          const hint = knownNames.length > 0 ? " Available: " + knownNames.join(", ") : "";
          const err = new ErrorCtor("Unknown batch tool '" + scopeLabel + prop + "'." + hint);
          err.name = "UnknownToolError";
          throw err;
        };
      }
    });

  const rootTools = objCreate(null);
  const nsMap = objCreate(null);
  for (let i = 0; i < specList.length; i++) {
    const s = specList[i];
    const invoke = async (args) => {
      const payload = args === undefined ? "{}" : jsonStringify(args);
      const rawRes = await new OrigPromise((resolve) => {
        scheduleHostCall(s.key, payload === undefined ? "{}" : payload, resolve);
      });
      const parsed = jsonParse(rawRes);
      if (!parsed.ok) {
        const err = new ErrorCtor(parsed.message);
        err.name = parsed.kind || "ToolExecutionError";
        throw err;
      }
      return parsed.value;
    };
    if (s.namespace) {
      if (!nsMap[s.namespace]) nsMap[s.namespace] = objCreate(null);
      nsMap[s.namespace][s.name] = invoke;
    } else {
      rootTools[s.name] = invoke;
    }
  }
  for (const ns of objKeys(nsMap)) {
    const frozenNs = objFreeze(nsMap[ns]);
    rootTools[ns] = makeUnknownProxy("tools." + ns + ".", frozenNs, objKeys(nsMap[ns]));
  }
  const frozenRoot = objFreeze(rootTools);
  objDefineProperty(globalThis, "tools", {
    value: makeUnknownProxy("tools.", frozenRoot, objKeys(rootTools)),
    writable: false,
    configurable: false
  });
  objDefineProperty(globalThis, "search", {
    value: async (query) => {
      const q = typeof query === "string" ? query.trim().toLowerCase() : "";
      return specList
        .filter((s) => !q || s.key.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
        .map((s) => ({ tool: s.key, description: s.description }));
    },
    writable: false,
    configurable: false
  });
  const runCheckpoint = (label, summary) => {
    if (typeof label !== "string" || label.trim().length === 0) {
      throw new TypeErrorCtor("checkpoint(label, summary?) requires a non-empty string label.");
    }
    const serialized = summary === undefined ? "" : (jsonStringify(summary) ?? "");
    return new OrigPromise((resolve) => {
      scheduleHostCheckpoint(label.trim(), serialized, () => resolve(summary));
    });
  };
  objDefineProperty(globalThis, "checkpoint", { value: runCheckpoint, writable: false, configurable: false });
  objDefineProperty(globalThis, "code", { value: objFreeze({ checkpoint: runCheckpoint }), writable: false, configurable: false });
  objDefineProperty(globalThis, "store", {
    value: (key, value) => {
      if (typeof key !== "string" || key.trim().length === 0) {
        throw new TypeErrorCtor("store(key, value) requires a non-empty string key.");
      }
      const serialized = jsonStringify(value === undefined ? null : value);
      if (serialized === undefined) {
        throw new TypeErrorCtor("store(key, value) requires a JSON-serializable value.");
      }
      const storeRes = jsonParse(hostStore(key, serialized));
      if (!storeRes.ok) {
        const err = new RangeErrorCtor(storeRes.message);
        err.name = "SessionStoreQuotaExceeded";
        throw err;
      }
      return value;
    },
    writable: false,
    configurable: false
  });
  objDefineProperty(globalThis, "load", {
    value: (key) => {
      if (typeof key !== "string" || key.trim().length === 0) return undefined;
      const raw = hostLoad(key);
      return raw === undefined ? undefined : jsonParse(raw);
    },
    writable: false,
    configurable: false
  });
  const fmt = (args) =>
    args.map((a) => (typeof a === "string" ? a : jsonStringify(a) ?? StringFn(a))).join(" ");
  objDefineProperty(globalThis, "console", {
    value: objFreeze({
      log: (...a) => hostLog(fmt(a)),
      info: (...a) => hostLog(fmt(a)),
      warn: (...a) => hostLog("[warn] " + fmt(a)),
      error: (...a) => hostLog("[error] " + fmt(a))
    }),
    writable: false,
    configurable: false
  });
  let pendingStart = null;
  objDefineProperty(globalThis, "__oaDrainDeliveries", {
    value: () => {
      if (pendingStart !== null) {
        const startFn = pendingStart;
        pendingStart = null;
        startFn();
      }
      while (deliveryQueue.length > 0) {
        const next = deliveryQueue.shift();
        next.cb(next.rawRes);
      }
    },
    writable: false,
    configurable: false,
    enumerable: false
  });
  return objFreeze({
    enqueueDelivery: (cb, rawRes) => {
      deliveryQueue.push({ cb, rawRes });
    },
    rejectDynamicImport,
    armRunner: (runnerFn, onDone) => {
      pendingStart = () => {
        runnerFn(
          (v) => onDone(true, v),
          (e) => onDone(false, e)
        );
      };
    }
  });
})`

export const formatBatchFailureText = (
  kind: string,
  message: string,
  admittedCalls: ReadonlyArray<string>,
  checkpoints: ReadonlyArray<BatchCheckpoint> = [],
  rollbackReport?: RollbackReport | undefined
): string => {
  const checkpointsNote =
    checkpoints.length > 0
      ? `\nCompleted checkpoints before failure (${checkpoints.length}): ${checkpoints
          .map((cp) => {
            const summaryPart =
              cp.summary !== undefined ? `=${JSON.stringify(cp.summary)}` : ""
            return `${cp.label}@call#${cp.toolCallsAtCheckpoint}${summaryPart}`
          })
          .join(", ")}. Do NOT re-apply mutations from completed checkpoints.`
      : ""
  const completedNote =
    admittedCalls.length > 0
      ? `\nAdmitted inner tool calls before failure: ${admittedCalls.length} (${admittedCalls.join(", ")}).`
      : ""
  const rollbackNote =
    rollbackReport &&
    (rollbackReport.compensatedCalls.length > 0 ||
      rollbackReport.restoredFiles.length > 0 ||
      rollbackReport.unrollableSteps.length > 0)
      ? `\n${formatRollbackReportBlock(rollbackReport)}`
      : ""
  return `[execute_batch ${kind}] ${message}${checkpointsNote}${completedNote}${rollbackNote}`
}

const DRAIN_DELIVERIES_SCRIPT = new vm.Script("__oaDrainDeliveries()")

export const executeBatchProgram = (
  input: ExecuteBatchProgramInput
): Effect.Effect<ExecuteBatchProgramOutcome> =>
  Effect.gen(function* () {
    const validated = validateExecuteBatchCode(input.code, input.background)
    if (!validated.ok) {
      return {
        ok: false,
        text: validated.error,
        errorKind: "ValidationError",
        toolCallsCount: 0,
        toolsInvoked: [],
        checkpoints: [],
        warnings: []
      }
    }

    const stripped = stripBatchTypeScriptSyntax(validated.code)
    if (!stripped.ok) {
      return {
        ok: false,
        text: formatBatchFailureText(stripped.errorKind, stripped.error, [], []),
        errorKind: stripped.errorKind,
        toolCallsCount: 0,
        toolsInvoked: [],
        checkpoints: [],
        warnings: []
      }
    }

    const timeoutMs = clampExecuteBatchTimeoutMs(input.timeoutMs)
    const cpuBudgetMs = Math.max(
      20,
      Math.min(timeoutMs, Math.floor(input.cpuTimeoutMs ?? timeoutMs))
    )
    const maxToolCalls = Math.max(
      1,
      Math.min(
        EXECUTE_BATCH_MAX_TOOL_CALLS,
        Math.floor(input.maxToolCalls ?? EXECUTE_BATCH_MAX_TOOL_CALLS)
      )
    )
    const maxConsecutiveIdentical = Math.max(
      2,
      Math.floor(
        input.maxConsecutiveIdenticalCalls ?? EXECUTE_BATCH_MAX_CONSECUTIVE_IDENTICAL_CALLS
      )
    )

    let vmRejectDynamicImport: (() => Promise<never>) | null = null
    let userFactoryScript: vm.Script
    try {
      const safeBatchCode = rewriteDynamicImportExpressions(stripped.code)
      userFactoryScript = new vm.Script(
        `(function(onOk, onErr) { (async () => {\n${safeBatchCode}\n})().then(onOk, onErr); })`,
        {
          filename: "execute_batch.js",
          lineOffset: -1,
          importModuleDynamically: () => {
            if (vmRejectDynamicImport) {
              return vmRejectDynamicImport()
            }
            return Promise.reject(new EvalError("Dynamic import() is disabled in execute_batch."))
          }
        }
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        text: formatBatchFailureText("SyntaxError", msg, [], []),
        errorKind: "SyntaxError",
        toolCallsCount: 0,
        toolsInvoked: [],
        checkpoints: [],
        warnings: []
      }
    }

    const enforceScopeBounds =
      input.enforcePreflightScopeBounds ??
      Boolean(input.consolidatedPreflightApprover || input.enableConsolidatedPreflight)

    const shouldRunPreflight = Boolean(
      input.preflightValidator ||
        input.consolidatedPreflightApprover ||
        input.enableConsolidatedPreflight ||
        enforceScopeBounds
    )

    let preflightCard: ConsolidatedBatchPreflightCard | undefined
    if (shouldRunPreflight) {
      const preflight = yield* dryRunPreflightBatchProgram(input)
      preflightCard = buildConsolidatedBatchPreflightCard(preflight, input.tools)

      if (input.preflightValidator) {
        for (const call of preflight.calls) {
          if (call.tainted) continue
          const rawDecision = input.preflightValidator(call)
          const decision = Effect.isEffect(rawDecision) ? yield* rawDecision : rawDecision
          if (!decision.ok) {
            return {
              ok: false,
              text: formatBatchFailureText("PreflightPolicyError", decision.reason, [], []),
              errorKind: "PreflightPolicyError",
              toolCallsCount: 0,
              toolsInvoked: [],
              checkpoints: [],
              warnings: [],
              preflightCard
            }
          }
        }
      }

      if (input.consolidatedPreflightApprover) {
        const rawApproval = input.consolidatedPreflightApprover(preflightCard)
        const approval = Effect.isEffect(rawApproval) ? yield* rawApproval : rawApproval
        if (!approval.approved) {
          return {
            ok: false,
            text: formatBatchFailureText("PreflightPolicyError", approval.reason, [], []),
            errorKind: "PreflightPolicyError",
            toolCallsCount: 0,
            toolsInvoked: [],
            checkpoints: [],
            warnings: [],
            preflightCard
          }
        }
      }
    }

    const dispatchMap = new Map<string, BatchProgramToolSpec>()
    const serializableSpecs: Array<{
      readonly key: string
      readonly name: string
      readonly namespace: string
      readonly description: string
    }> = []

    const hasInlineCompensators = input.tools.some((t) => typeof t.compensate === "function")
    const effectiveRollbackRegistry: RollbackToolRegistry | undefined =
      input.rollbackRegistry ??
      (hasInlineCompensators || input.workspaceCheckpointDir !== undefined
        ? createRollbackToolRegistry()
        : undefined)

    for (const spec of input.tools) {
      if (BATCH_DISALLOWED_TOOL_NAMES.has(spec.name)) continue
      const ns = spec.namespace?.trim() ?? ""
      const key = ns.length > 0 ? `${ns}.${spec.name}` : spec.name
      dispatchMap.set(key, spec)
      serializableSpecs.push({
        key,
        name: spec.name,
        namespace: ns,
        description: spec.description
      })
    }

    const rollbackTx: RollbackTransaction | undefined = effectiveRollbackRegistry
      ? yield* effectiveRollbackRegistry
          .beginTransactionEffect({
            ...(input.workspaceCheckpointDir !== undefined
              ? { workspaceDir: input.workspaceCheckpointDir }
              : {})
          })
          .pipe(Effect.orElseSucceed(() => undefined))
      : undefined

    const sessionStore = input.sessionStore ?? createBatchSessionStore()
    const admittedCalls: Array<string> = []
    const fullPipelineRoutedCalls: Array<string> = []
    const checkpoints: Array<BatchCheckpoint> = []
    const logs: Array<string> = []
    const warnings: Array<string> = []
    const abortController = new AbortController()

    let lastCallSignature: string | null = null
    let consecutiveIdenticalCount = 0
    let inFlightCalls = 0
    let sawConcurrentCalls = false
    let sequentialReadOnlyStreak = 0
    let maxSequentialReadOnlyStreak = 0
    let usedCpuMs = 0
    let cumulativeSpendMsat = 0
    let cumulativeSpendUsdMicros = 0
    let failedStepIndex: number | null = null
    let lastInnerFailureKind: string | null = null
    let deoptFailure: BatchAdminHookDeoptError | null = null
    let pendingCheckpointChain: Promise<void> = Promise.resolve()

    const resolvePostHookResultAsync = async <T>(
      maybeRes: T | Promise<T> | Effect.Effect<T, string>
    ): Promise<T> => {
      if (Effect.isEffect(maybeRes)) {
        return runBatchBoundary(maybeRes)
      }
      return await maybeRes
    }

    const getRemainingCpuSliceMs = (): number => Math.max(5, Math.ceil(cpuBudgetMs - usedCpuMs))

    const hostLog = (line: string): void => {
      if (logs.length < MAX_CAPTURED_BATCH_LOGS) {
        logs.push(String(line))
      }
    }

    const recordAndCaptureCheckpointAsync = (
      label: string,
      summaryJson: string
    ): Promise<void> => {
      if (checkpoints.length < EXECUTE_BATCH_MAX_CHECKPOINTS) {
        const summaryVal =
          summaryJson.length > 0
            ? Option.getOrUndefined(decodeBatchJsonOption(summaryJson))
            : undefined
        checkpoints.push({
          label,
          ...(summaryVal !== undefined ? { summary: summaryVal } : {}),
          toolCallsAtCheckpoint: admittedCalls.length
        })
      }
      if (rollbackTx) {
        const next = pendingCheckpointChain.then(() =>
          runBatchBoundary(
            rollbackTx
              .captureCheckpointEffect(label)
              .pipe(Effect.asVoid, Effect.orElseSucceed(() => undefined))
          )
        )
        pendingCheckpointChain = next
        return next
      }
      return pendingCheckpointChain
    }

    const hostStore = (key: string, serializedValue: string): string => {
      const nextBytes = computeSessionStoreBytes(sessionStore, key, serializedValue)
      if (nextBytes > EXECUTE_BATCH_MAX_SESSION_STORE_BYTES) {
        return JSON.stringify({
          ok: false,
          message: `Session store quota exceeded (${nextBytes} bytes > ${EXECUTE_BATCH_MAX_SESSION_STORE_BYTES} bytes max).`
        })
      }
      sessionStore.set(key, serializedValue)
      return JSON.stringify({ ok: true })
    }

    const hostLoad = (key: string): string | undefined => sessionStore.get(key)

    const runHostCall = async (key: string, jsonArgs: string): Promise<string> => {
      await pendingCheckpointChain
      if (abortController.signal.aborted) {
        lastInnerFailureKind = "TimeoutExceeded"
        return JSON.stringify({
          ok: false,
          kind: "TimeoutExceeded",
          message: `Batch execution exceeded hard timeout of ${timeoutMs}ms.`
        })
      }
      const spec = dispatchMap.get(key)
      if (!spec) {
        lastInnerFailureKind = "UnknownToolError"
        return JSON.stringify({
          ok: false,
          kind: "UnknownToolError",
          message: `Unknown batch tool '${key}'.`
        })
      }

      const { parsed: parsedArgs, canonical: canonicalArgs } = decodeAndCanonicalizeArgs(jsonArgs)
      const callSignature = `${key}\0${canonicalArgs}`
      if (callSignature === lastCallSignature) {
        consecutiveIdenticalCount += 1
      } else {
        lastCallSignature = callSignature
        consecutiveIdenticalCount = 1
      }

      if (consecutiveIdenticalCount >= maxConsecutiveIdentical) {
        lastInnerFailureKind = "PollingLoopDetected"
        return JSON.stringify({
          ok: false,
          kind: "PollingLoopDetected",
          message: `Refused (BusyPollError / PollingLoopDetected): '${key}' was invoked ${consecutiveIdenticalCount} consecutive times with identical arguments. Polling loops are disallowed inside execute_batch; return current status to the caller instead.`
        })
      }

      if (admittedCalls.length >= maxToolCalls) {
        lastInnerFailureKind = "ToolCallLimitExceeded"
        return JSON.stringify({
          ok: false,
          kind: "ToolCallLimitExceeded",
          message: `Exceeded maximum inner tool call limit of ${maxToolCalls}.`
        })
      }

      const specNamespace = spec.namespace?.trim() ?? ""
      const deoptHook = findTopLevelDeoptMatchingHook({
        toolKey: key,
        toolName: spec.name,
        namespace: specNamespace,
        activeHooks: input.activeHooks,
        hasFullPipelineExecutor: typeof spec.fullPipelineExecute === "function",
        deoptTier3Hooks: input.deoptOnTier3Hook
      })
      if (deoptHook) {
        const deoptMsg = formatBatchAdminHookDeoptMessage(key, deoptHook)
        deoptFailure = new BatchAdminHookDeoptError({
          toolKey: key,
          hookId: deoptHook.id,
          hookTier: deoptHook.tier,
          requiresTopLevelTurn: deoptHook.requiresTopLevelTurn === true,
          message: deoptMsg
        })
        failedStepIndex = admittedCalls.length
        lastInnerFailureKind = "BatchAdminHookDeoptError"
        return JSON.stringify({
          ok: false,
          kind: "BatchAdminHookDeoptError",
          message: deoptMsg
        })
      }

      // Enforce consolidated preflight scope & spend bounds when active (#14930)
      if (preflightCard && enforceScopeBounds) {
        const callSpend = extractSpendFromArgsOrSpec(parsedArgs, spec)
        const nextMsat = cumulativeSpendMsat + callSpend.msat
        const nextUsd = cumulativeSpendUsdMicros + callSpend.usdMicros
        const scopeErr = verifyLiveBatchCallWithinPreflightBounds({
          card: preflightCard,
          toolKey: key,
          spec,
          liveArgs: parsedArgs,
          cumulativeMsatAfterCall: nextMsat,
          cumulativeUsdMicrosAfterCall: nextUsd
        })
        if (scopeErr) {
          failedStepIndex = admittedCalls.length
          lastInnerFailureKind = "PreflightPolicyError"
          return JSON.stringify({
            ok: false,
            kind: "PreflightPolicyError",
            message: scopeErr.message
          })
        }
        cumulativeSpendMsat = nextMsat
        cumulativeSpendUsdMicros = nextUsd
      }

      const isReadOnly = inferToolSpecReadOnly(spec)
      if (inFlightCalls > 0) {
        sawConcurrentCalls = true
        sequentialReadOnlyStreak = 0
      } else if (isReadOnly) {
        sequentialReadOnlyStreak += 1
        if (sequentialReadOnlyStreak > maxSequentialReadOnlyStreak) {
          maxSequentialReadOnlyStreak = sequentialReadOnlyStreak
        }
      } else {
        sequentialReadOnlyStreak = 0
      }

      const stepIdx = admittedCalls.length
      admittedCalls.push(key)
      inFlightCalls += 1

      // Admin-Hook (`Tier >= 3`) fast-path bypass block (#14930):
      // Disable `fastPathExecute` whenever any Workspace/User/Admin hook matches this inner tool!
      const tier3HookMatched = hasTier3OrHigherMatchingHook(
        key,
        spec.name,
        spec.namespace?.trim() ?? "",
        input.activeHooks
      )
      if (tier3HookMatched) {
        fullPipelineRoutedCalls.push(key)
      }
      const chosenExecutor = tier3HookMatched
        ? (spec.fullPipelineExecute ?? spec.execute)
        : (spec.fastPathExecute ?? spec.execute)

      try {
        const exit = await runBatchBoundary(chosenExecutor(parsedArgs ?? {}).pipe(Effect.result), {
          signal: abortController.signal
        })
        if (exit._tag === "Failure") {
          let errMsg = String(exit.failure)
          if (input.modWorker) {
            const modHookErrExit = await runBatchBoundary(
              input.modWorker
                .invokeModHooksEffect({
                  stage: "execute.after",
                  postApprovalImmutable: false,
                  event: {
                    tool: key,
                    sessionID: input.sessionId ?? "batch",
                    callID: `batch_step_${stepIdx}`,
                    input: parsedArgs ?? {},
                    status: "error",
                    error: { message: errMsg }
                  }
                })
                .pipe(Effect.result),
              { signal: abortController.signal }
            )
            if (modHookErrExit._tag === "Failure") {
              errMsg = `${errMsg} [mod execute.after error: ${modHookErrExit.failure.message}]`
            }
          }
          if (input.onPostToolUseFailure) {
            try {
              const failHookOut = await resolvePostHookResultAsync(
                input.onPostToolUseFailure({
                  stepIndex: stepIdx,
                  toolKey: key,
                  toolName: spec.name,
                  namespace: specNamespace,
                  args: parsedArgs ?? {},
                  rawArgs: canonicalArgs,
                  error: errMsg
                })
              )
              if (failHookOut?.updatedError !== undefined) {
                errMsg = failHookOut.updatedError
              }
              if (failHookOut?.additionalContext) {
                warnings.push(failHookOut.additionalContext)
                hostLog(failHookOut.additionalContext)
              }
            } catch (hookFailureErr) {
              errMsg = `${errMsg} [PostToolUseFailure hook error: ${hookFailureErr instanceof Error ? hookFailureErr.message : String(hookFailureErr)}]`
            }
          }
          failedStepIndex = stepIdx
          lastInnerFailureKind = "ToolExecutionError"
          return JSON.stringify({
            ok: false,
            kind: "ToolExecutionError",
            message: errMsg
          })
        }
        let outValue: Schema.Json = exit.success ?? null
        if (input.modWorker) {
          const modAfterExit = await runBatchBoundary(
            input.modWorker
              .invokeModHooksEffect({
                stage: "execute.after",
                postApprovalImmutable: false,
                event: {
                  tool: key,
                  sessionID: input.sessionId ?? "batch",
                  callID: `batch_step_${stepIdx}`,
                  input: parsedArgs ?? {},
                  status: "completed",
                  result: outValue
                }
              })
              .pipe(Effect.result),
            { signal: abortController.signal }
          )
          if (modAfterExit._tag === "Failure") {
            failedStepIndex = stepIdx
            lastInnerFailureKind = "ToolExecutionError"
            return JSON.stringify({
              ok: false,
              kind: "ToolExecutionError",
              message: `[${modAfterExit.failure._tag}] ${modAfterExit.failure.message}`
            })
          }
        }
        if (input.onPostToolUse) {
          try {
            const postHookOut = await resolvePostHookResultAsync(
              input.onPostToolUse({
                stepIndex: stepIdx,
                toolKey: key,
                toolName: spec.name,
                namespace: specNamespace,
                args: parsedArgs ?? {},
                rawArgs: canonicalArgs,
                result: outValue
              })
            )
            if (postHookOut?.updatedResult !== undefined) {
              outValue = postHookOut.updatedResult
            }
            if (postHookOut?.additionalContext) {
              warnings.push(postHookOut.additionalContext)
              hostLog(postHookOut.additionalContext)
            }
          } catch (postHookErr) {
            failedStepIndex = stepIdx
            lastInnerFailureKind = "ToolExecutionError"
            return JSON.stringify({
              ok: false,
              kind: "ToolExecutionError",
              message: postHookErr instanceof Error ? postHookErr.message : String(postHookErr)
            })
          }
        }
        if (rollbackTx) {
          rollbackTx.recordForwardStep({
            stepIndex: stepIdx,
            toolKey: key,
            args: parsedArgs ?? {},
            forwardResult: outValue,
            readOnly: isReadOnly,
            ...(spec.compensate ? { inlineCompensate: spec.compensate } : {})
          })
        }
        return JSON.stringify({
          ok: true,
          value: outValue
        })
      } finally {
        inFlightCalls = Math.max(0, inFlightCalls - 1)
      }
    }

    const emitSequentialReadWarningIfNeeded = (): void => {
      if (
        maxSequentialReadOnlyStreak >= EXECUTE_BATCH_SEQUENTIAL_READ_WARN_THRESHOLD &&
        !sawConcurrentCalls
      ) {
        const hint = `[hint] Detected ${maxSequentialReadOnlyStreak} sequential read-only tool calls without concurrency; wrap independent reads in \`await Promise.all([...])\` or \`await Promise.allSettled([...])\` to reduce batch latency.`
        warnings.push(hint)
        hostLog(hint)
      }
    }

    const buildFailedOutcome = (
      kind: string,
      msg: string,
      rollbackReport?: RollbackReport
    ): ExecuteBatchProgramOutcome => ({
      ok: false,
      text: formatBatchFailureText(kind, msg, admittedCalls, checkpoints, rollbackReport),
      errorKind: kind,
      toolCallsCount: admittedCalls.length,
      toolsInvoked: [...admittedCalls],
      checkpoints: [...checkpoints],
      warnings: [...warnings],
      ...(preflightCard ? { preflightCard } : {}),
      ...(fullPipelineRoutedCalls.length > 0
        ? { fullPipelineRoutedCalls: [...fullPipelineRoutedCalls] }
        : {}),
      ...(rollbackReport ? { rollbackReport } : {})
    })

    const buildSuccessOutcome = (val: unknown): ExecuteBatchProgramOutcome => ({
      ok: true,
      text: formatBatchSuccessText(val, logs),
      value: val,
      toolCallsCount: admittedCalls.length,
      toolsInvoked: [...admittedCalls],
      checkpoints: [...checkpoints],
      warnings: [...warnings],
      ...(preflightCard ? { preflightCard } : {}),
      ...(fullPipelineRoutedCalls.length > 0
        ? { fullPipelineRoutedCalls: [...fullPipelineRoutedCalls] }
        : {})
    })

    // Optional out-of-main-thread `modWorker` execution backend (#14930)
    if (input.modWorker) {
      const workerExit = yield* input.modWorker
        .evalBatchProgramInWorkerEffect({
          code: stripped.code,
          batchTools: serializableSpecs,
          initialStoreEntries: Array.from(sessionStore.entries()),
          maxStoreBytes: EXECUTE_BATCH_MAX_SESSION_STORE_BYTES,
          onBatchToolCall: async (toolKey, payload) => {
            const rawJson = await runHostCall(toolKey, JSON.stringify(payload ?? {}))
            const decoded = Option.getOrUndefined(decodeBatchJsonOption(rawJson))
            if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) {
              const rec = decoded as Record<string, unknown>
              return {
                ok: rec["ok"] === true,
                value: rec["value"],
                ...(typeof rec["kind"] === "string" ? { kind: rec["kind"] } : {}),
                ...(typeof rec["message"] === "string" ? { message: rec["message"] } : {})
              }
            }
            return { ok: false, kind: "ToolExecutionError", message: rawJson }
          },
          onBatchCheckpoint: async (label, summaryJson) => {
            await recordAndCaptureCheckpointAsync(label, summaryJson)
          },
          onLogsAndStore: (workerLogs, workerStoreEntries) => {
            for (const line of workerLogs) {
              hostLog(line)
            }
            for (const [existingKey] of Array.from(sessionStore.entries())) {
              sessionStore.delete(existingKey)
            }
            for (const [k, v] of workerStoreEntries) {
              sessionStore.set(k, v)
            }
          }
        })
        .pipe(
          Effect.ensuring(Effect.sync(() => abortController.abort())),
          Effect.result,
          Effect.timeoutOption(Duration.millis(timeoutMs))
        )

      yield* Effect.promise(() => pendingCheckpointChain)
      emitSequentialReadWarningIfNeeded()

      if (deoptFailure !== null) {
        const deoptErr: BatchAdminHookDeoptError = deoptFailure
        const rollbackReport = rollbackTx
          ? yield* rollbackTx.unwindEffect(
              failedStepIndex ?? admittedCalls.length,
              deoptErr.message
            )
          : undefined
        return buildFailedOutcome("BatchAdminHookDeoptError", deoptErr.message, rollbackReport)
      }
      if (workerExit._tag === "None") {
        const msg = `Batch execution exceeded hard timeout of ${timeoutMs}ms (max ${EXECUTE_BATCH_MAX_TIMEOUT_MS}ms).`
        const rollbackReport = rollbackTx
          ? yield* rollbackTx.unwindEffect(failedStepIndex ?? admittedCalls.length, msg)
          : undefined
        return buildFailedOutcome("TimeoutExceeded", msg, rollbackReport)
      }
      if (workerExit.value._tag === "Failure") {
        const err = workerExit.value.failure
        const resolvedKind =
          err._tag === "ModWorkerError"
            ? err.code === "syntax_error"
              ? "SyntaxError"
              : err.message.includes("Session store quota exceeded")
                ? "SessionStoreQuotaExceeded"
                : err.message.includes("Unknown batch tool")
                  ? "UnknownToolError"
                  : (lastInnerFailureKind ?? err._tag)
            : err._tag
        const rollbackReport = rollbackTx
          ? yield* rollbackTx.unwindEffect(
              failedStepIndex ?? Math.max(0, admittedCalls.length - 1),
              err.message
            )
          : undefined
        return buildFailedOutcome(resolvedKind, err.message, rollbackReport)
      }
      return buildSuccessOutcome(workerExit.value.success.value)
    }

    const ctx = vm.createContext(Object.create(null), {
      codeGeneration: { strings: false, wasm: false },
      microtaskMode: "afterEvaluate"
    })

    let settleBatch:
      | ((
          outcome:
            | { readonly ok: true; readonly val: unknown }
            | { readonly ok: false; readonly err: unknown }
        ) => void)
      | null = null

    const deliverCallbackToVm = (cb: (raw: string) => void, rawRes: string): void => {
      if (abortController.signal.aborted) return
      if (usedCpuMs >= cpuBudgetMs) {
        settleBatch?.({
          ok: false,
          err: Object.assign(new Error("Script CPU budget exceeded."), {
            code: "ERR_SCRIPT_EXECUTION_TIMEOUT"
          })
        })
        return
      }
      vmBootstrap.enqueueDelivery(cb, rawRes)
      const t0 = performance.now()
      try {
        DRAIN_DELIVERIES_SCRIPT.runInContext(ctx, { timeout: getRemainingCpuSliceMs() })
        usedCpuMs += performance.now() - t0
      } catch (err) {
        usedCpuMs += performance.now() - t0
        settleBatch?.({ ok: false, err })
      }
    }

    const vmBootstrap = (new vm.Script(VM_BOOTSTRAP_SOURCE).runInContext(ctx) as (
      scheduleCall: (key: string, payload: string, resolve: (raw: string) => void) => void,
      scheduleCheckpoint: (label: string, summaryJson: string, done: () => void) => void,
      log: typeof hostLog,
      storeFn: typeof hostStore,
      loadFn: typeof hostLoad,
      specJson: string
    ) => {
      readonly enqueueDelivery: (cb: (raw: string) => void, rawRes: string) => void
      readonly rejectDynamicImport: () => Promise<never>
      readonly armRunner: (
        runnerFn: (onOk: (val: unknown) => void, onErr: (err: unknown) => void) => void,
        onDone: (ok: boolean, valOrErr: unknown) => void
      ) => void
    })(
      (key, payload, resolve) => {
        void runHostCall(key, payload).then(
          (rawRes) => deliverCallbackToVm(resolve, rawRes),
          (err) => settleBatch?.({ ok: false, err })
        )
      },
      (label, summaryJson, done) => {
        void recordAndCaptureCheckpointAsync(label, summaryJson).then(
          () => deliverCallbackToVm(() => done(), "ok"),
          (err) => settleBatch?.({ ok: false, err })
        )
      },
      hostLog,
      hostStore,
      hostLoad,
      JSON.stringify(serializableSpecs)
    )
    vmRejectDynamicImport = vmBootstrap.rejectDynamicImport

    const runEffect = Effect.callback<unknown, { readonly kind: string; readonly message: string }>(
      (resume) => {
        let settled = false
        settleBatch = (outcome) => {
          if (settled) return
          settled = true
          if (!outcome.ok) {
            resume(Effect.fail(classifyBatchError(outcome.err)))
            return
          }
          const rawVal = outcome.val
          if (
            rawVal === undefined ||
            rawVal === null ||
            typeof rawVal === "string" ||
            typeof rawVal === "number" ||
            typeof rawVal === "boolean"
          ) {
            resume(Effect.succeed(rawVal))
            return
          }
          const serialized = JSON.stringify(rawVal)
          if (serialized === undefined) {
            resume(Effect.succeed(undefined))
            return
          }
          resume(Effect.succeed(Option.getOrUndefined(decodeBatchJsonOption(serialized))))
        }

        try {
          const t0 = performance.now()
          const runnerFn = userFactoryScript.runInContext(ctx, {
            timeout: getRemainingCpuSliceMs()
          }) as (onOk: (val: unknown) => void, onErr: (err: unknown) => void) => void
          vmBootstrap.armRunner(runnerFn, (ok, valOrErr) => {
            if (ok) {
              settleBatch?.({ ok: true, val: valOrErr })
            } else {
              settleBatch?.({ ok: false, err: valOrErr })
            }
          })
          DRAIN_DELIVERIES_SCRIPT.runInContext(ctx, { timeout: getRemainingCpuSliceMs() })
          usedCpuMs += performance.now() - t0
        } catch (err) {
          settleBatch({ ok: false, err })
        }
      }
    ).pipe(
      Effect.ensuring(Effect.sync(() => abortController.abort())),
      Effect.result,
      Effect.timeoutOption(Duration.millis(timeoutMs))
    )

    const timed = yield* runEffect
    yield* Effect.promise(() => pendingCheckpointChain)
    emitSequentialReadWarningIfNeeded()

    if (deoptFailure !== null) {
      abortController.abort()
      const deoptErr: BatchAdminHookDeoptError = deoptFailure
      const rollbackReport = rollbackTx
        ? yield* rollbackTx.unwindEffect(
            failedStepIndex ?? admittedCalls.length,
            deoptErr.message
          )
        : undefined
      return buildFailedOutcome("BatchAdminHookDeoptError", deoptErr.message, rollbackReport)
    }

    if (timed._tag === "None") {
      abortController.abort()
      const msg = `Batch execution exceeded hard timeout of ${timeoutMs}ms (max ${EXECUTE_BATCH_MAX_TIMEOUT_MS}ms).`
      const rollbackReport = rollbackTx
        ? yield* rollbackTx.unwindEffect(failedStepIndex ?? admittedCalls.length, msg)
        : undefined
      return buildFailedOutcome("TimeoutExceeded", msg, rollbackReport)
    }

    const res = timed.value
    if (res._tag === "Failure") {
      const effectiveMsg =
        res.failure.kind === "TimeoutExceeded"
          ? `Batch execution exceeded hard timeout of ${timeoutMs}ms (max ${EXECUTE_BATCH_MAX_TIMEOUT_MS}ms).`
          : res.failure.message
      const rollbackReport = rollbackTx
        ? yield* rollbackTx.unwindEffect(
            failedStepIndex ?? Math.max(0, admittedCalls.length - 1),
            effectiveMsg
          )
        : undefined
      return buildFailedOutcome(res.failure.kind, effectiveMsg, rollbackReport)
    }

    return buildSuccessOutcome(res.success)
  })

export interface BuildExecuteBatchToolDeps {
  readonly listRegisteredTools: () => Effect.Effect<
    ReadonlyArray<Tool.Info & { readonly id: string }>
  >
  readonly dynamicRegistry: DynamicToolRegistryLike
  readonly suppressOpenCodeSessionSearch: boolean
  readonly isPsionicSession: (sessionID: string) => boolean
  readonly diagnostics: OaHarnessDiagnostics
  readonly activeHooks?: ReadonlyArray<BatchActiveHookDescriptor> | undefined
  readonly getActiveHooks?: (() => ReadonlyArray<BatchActiveHookDescriptor>) | undefined
  readonly deoptOnTier3Hook?: boolean | undefined
  readonly onPostToolUse?: BatchInnerPostToolUseCallback | undefined
  readonly onPostToolUseFailure?: BatchInnerPostToolUseFailureCallback | undefined
  readonly rollbackRegistry?: RollbackToolRegistry | undefined
  readonly workspaceCheckpointDir?: string | undefined
  readonly enableConsolidatedPreflight?: boolean | undefined
  readonly consolidatedPreflightApprover?: BatchConsolidatedPreflightApprover | undefined
  readonly enforcePreflightScopeBounds?: boolean | undefined
  readonly modWorker?: ModWorkerSupervisor | undefined
  readonly invokeAuditedInnerTool: (opts: {
    readonly sessionID: string
    readonly targetId: string
    readonly namespace: string
    readonly toolName: string
    readonly entry?: DynamicToolEntry | undefined
    readonly rawArgs: unknown
    readonly callTool: (name: string, input: unknown) => Effect.Effect<Tool.Result, Tool.Error>
  }) => Effect.Effect<Tool.Result, Tool.Error>
}

export const EXECUTE_BATCH_DESCRIPTION = [
  "Run a confined JavaScript batch program to compose high-fanout structured MCP or read-only tool calls in memory without sequential LLM round-trips.",
  "USE ONLY WHEN: fanning out, paginating, or joining results across >= 8 structured MCP or read-only tool calls where sequential turns would copy intermediate IDs/JSON back and forth.",
  "NEVER USE FOR: normal 1–5 call `read`/`glob`/`grep`/`edit` coding steps (emit parallel native tool calls instead) or OS commands (use `shell`).",
  "Runtime rules: write plain JS (no code fences); call `await tools.<namespace>.<toolName>(args)` (or `await tools.read(args)` / `await tools.grep(args)`); run independent calls concurrently with `await Promise.all(...)` or `await Promise.allSettled(...)`; end with an explicit `return` of a compact summary.",
  "Structured JSON tools (MCP & `openagents`/`lsp`) return already-parsed JS objects/arrays directly (access fields like `res.items` directly without `JSON.parse`), while text tools (`read`, `grep`, `glob`) return strings. Imports, timers, `background` jobs, and `Bun.*`/`fs` globals are unavailable; hard timeout <= 120000ms."
].join("\n")

export const buildExecuteBatchTool = (deps: BuildExecuteBatchToolDeps): Tool.Info<any, any> => ({
  name: EXECUTE_BATCH_TOOL_NAME,
  options: { codemode: false },
  description: EXECUTE_BATCH_DESCRIPTION,
  input: {
    type: "object",
    properties: {
      code: {
        type: "string",
        description:
          "Plain JavaScript batch program (no markdown fences) calling `await tools.<namespace>.<tool>(args)` and returning a compact summary."
      },
      timeoutMs: {
        type: "number",
        description:
          "Optional wall-clock timeout in milliseconds (clamped to [50, 120000], default 60000)."
      }
    },
    required: ["code"],
    additionalProperties: false
  } as unknown as Tool.Info["input"],
  execute: (rawInput: unknown, toolCtx) =>
    Effect.gen(function* () {
      const sid = String(toolCtx.sessionID)
      if (deps.isPsionicSession(sid)) {
        return yield* new Tool.Error({
          message:
            "Refused: `openagents.execute_batch` is strictly disabled on <= 32K local Psionic profiles."
        })
      }
      const inpRec = unwrapExecuteBatchRawInput(rawInput)
      const validated = validateExecuteBatchCode(inpRec["code"], inpRec["background"])
      if (!validated.ok) {
        return yield* new Tool.Error({ message: validated.error })
      }
      const timeoutMs = clampExecuteBatchTimeoutMs(
        typeof inpRec["timeoutMs"] === "number" ? inpRec["timeoutMs"] : undefined
      )

      const allTools = yield* deps.listRegisteredTools()
      deps.dynamicRegistry.syncOpenCodeTools(allTools, {
        suppressOpenCodeSessionSearch: deps.suppressOpenCodeSessionSearch
      })

      const specs: Array<BatchProgramToolSpec> = []

      for (const reg of allTools) {
        const explicitNs = reg.options?.namespace?.trim() ?? ""
        if (explicitNs.length > 0) continue
        if (BATCH_DISALLOWED_TOOL_NAMES.has(reg.name)) continue
        specs.push({
          name: reg.name,
          description: reg.description ?? "",
          inputSchema: extractToolInputJsonSchema(reg.input),
          execute: (args) =>
            deps
              .invokeAuditedInnerTool({
                sessionID: sid,
                targetId: reg.id,
                namespace: "",
                toolName: reg.name,
                rawArgs: args ?? {},
                callTool: (name, input) => toolCtx.tool.call(name, input)
              })
              .pipe(
                Effect.map(parseInnerToolOutputForCodeMode),
                Effect.mapError((err) => err.message)
              )
        })
      }

      for (const nsInfo of deps.dynamicRegistry.listNamespaces()) {
        for (const entry of nsInfo.tools) {
          if (BATCH_DISALLOWED_TOOL_NAMES.has(entry.toolName)) continue
          specs.push({
            name: entry.toolName,
            namespace: entry.namespace,
            description: entry.description,
            inputSchema: (entry.inputSchema ?? {
              type: "object",
              properties: {},
              additionalProperties: true
            }) as Record<string, unknown>,
            execute: (args) =>
              deps
                .invokeAuditedInnerTool({
                  sessionID: sid,
                  targetId: entry.targetId,
                  namespace: entry.namespace,
                  toolName: entry.toolName,
                  entry,
                  rawArgs: args ?? {},
                  callTool: (name, input) => toolCtx.tool.call(name, input)
                })
                .pipe(
                  Effect.map(parseInnerToolOutputForCodeMode),
                  Effect.mapError((err) => err.message)
                )
          })
        }
      }

      deps.diagnostics.programmaticBatchCalls += 1

      const effectiveWorkspaceCheckpointDir =
        deps.workspaceCheckpointDir ??
        (deps.rollbackRegistry && toolCtx.directory ? toolCtx.directory : undefined)

      const resolvedActiveHooks = deps.getActiveHooks?.() ?? deps.activeHooks

      const outcome = yield* executeBatchProgram({
        code: validated.code,
        timeoutMs,
        maxToolCalls: EXECUTE_BATCH_MAX_TOOL_CALLS,
        sessionId: sid,
        ...(resolvedActiveHooks ? { activeHooks: resolvedActiveHooks } : {}),
        ...(deps.deoptOnTier3Hook !== undefined ? { deoptOnTier3Hook: deps.deoptOnTier3Hook } : {}),
        ...(deps.onPostToolUse ? { onPostToolUse: deps.onPostToolUse } : {}),
        ...(deps.onPostToolUseFailure ? { onPostToolUseFailure: deps.onPostToolUseFailure } : {}),
        ...(deps.rollbackRegistry ? { rollbackRegistry: deps.rollbackRegistry } : {}),
        ...(effectiveWorkspaceCheckpointDir
          ? { workspaceCheckpointDir: effectiveWorkspaceCheckpointDir }
          : {}),
        ...(deps.enableConsolidatedPreflight !== undefined
          ? { enableConsolidatedPreflight: deps.enableConsolidatedPreflight }
          : {}),
        ...(deps.consolidatedPreflightApprover
          ? { consolidatedPreflightApprover: deps.consolidatedPreflightApprover }
          : {}),
        ...(deps.enforcePreflightScopeBounds !== undefined
          ? { enforcePreflightScopeBounds: deps.enforcePreflightScopeBounds }
          : {}),
        ...(deps.modWorker ? { modWorker: deps.modWorker } : {}),
        tools: specs
      })

      if (!outcome.ok) {
        return yield* new Tool.Error({ message: outcome.text })
      }

      return {
        content: [{ type: "text" as const, text: outcome.text }],
        metadata: {
          batchToolCalls: outcome.toolCallsCount,
          toolsInvoked: outcome.toolsInvoked,
          ...(outcome.preflightCard ? { preflightSummary: outcome.preflightCard.summaryText } : {})
        }
      }
    })
})

const EXECUTE_BATCH_TOOL_BRAND = Symbol.for("@openagentsinc/agent/ExecuteBatchWorkspaceTool")

const ExecuteBatchArgsJson = Schema.fromJsonString(
  Schema.Struct({
    code: Schema.String,
    timeoutMs: Schema.optionalKey(Schema.Number),
    background: Schema.optionalKey(Schema.Boolean)
  })
)

export type ExecuteBatchInnerToolInvoker = (input: {
  readonly tool: WorkspaceTool
  readonly rawArgs: string
  readonly context: WorkspaceToolContext
}) => Effect.Effect<WorkspaceToolOutput>

export interface ExecuteBatchWorkspaceTool extends WorkspaceTool {
  readonly [EXECUTE_BATCH_TOOL_BRAND]: true
  readonly executeWithGate: (
    rawArgs: string,
    context: WorkspaceToolContext,
    invokeInnerTool: ExecuteBatchInnerToolInvoker
  ) => Effect.Effect<WorkspaceToolOutput>
}

export function isExecuteBatchTool(tool: WorkspaceTool): tool is ExecuteBatchWorkspaceTool {
  return (
    typeof tool === "object" &&
    tool !== null &&
    EXECUTE_BATCH_TOOL_BRAND in tool &&
    (tool as ExecuteBatchWorkspaceTool)[EXECUTE_BATCH_TOOL_BRAND] === true
  )
}

export interface CreateExecuteBatchToolOptions {
  readonly isEnabled: () => boolean
  readonly getAvailableTools: () => ReadonlyArray<WorkspaceTool>
  readonly defaultInvokeInnerTool: ExecuteBatchInnerToolInvoker
  readonly fastPathInvokeInnerTool?: ExecuteBatchInnerToolInvoker | undefined
  readonly fullPipelineInvokeInnerTool?: ExecuteBatchInnerToolInvoker | undefined
  readonly getActiveHooks?: (() => ReadonlyArray<BatchActiveHookDescriptor>) | undefined
  readonly deoptOnTier3Hook?: boolean | undefined
  readonly onPostToolUse?: BatchInnerPostToolUseCallback | undefined
  readonly onPostToolUseFailure?: BatchInnerPostToolUseFailureCallback | undefined
  readonly enableConsolidatedPreflight?: boolean | undefined
  readonly consolidatedPreflightApprover?: BatchConsolidatedPreflightApprover | undefined
  readonly enforcePreflightScopeBounds?: boolean | undefined
  readonly rollbackRegistry?: RollbackToolRegistry | undefined
  readonly workspaceCheckpointDir?: string | undefined
  readonly modWorker?: ModWorkerSupervisor | undefined
  readonly maxToolCalls?: number | undefined
  readonly sessionStore?: BatchSessionStore | undefined
  readonly preflightValidator?: BatchPreflightValidator | undefined
}

export function createExecuteBatchWorkspaceTool(
  options: CreateExecuteBatchToolOptions
): ExecuteBatchWorkspaceTool {
  const maxToolCalls = Math.max(
    1,
    Math.min(
      EXECUTE_BATCH_MAX_TOOL_CALLS,
      Math.floor(options.maxToolCalls ?? EXECUTE_BATCH_MAX_TOOL_CALLS)
    )
  )
  const sessionStore = options.sessionStore ?? createBatchSessionStore()

  const executeWithGate = (
    rawArgs: string,
    context: WorkspaceToolContext,
    invokeInnerTool: ExecuteBatchInnerToolInvoker
  ): Effect.Effect<WorkspaceToolOutput> =>
    Effect.gen(function* () {
      if (!options.isEnabled()) {
        return {
          ok: false,
          preview: "code mode disabled",
          content:
            "Refused: `execute_batch` (Code Mode) is opt-in and currently disabled. Enable with `/codemode on` or `OA_ENABLE_CODE_MODE=1`."
        }
      }

      const normalizedRawArgs = unwrapExecuteBatchRawJsonArgs(rawArgs)
      const decoded = Schema.decodeOption(ExecuteBatchArgsJson)(normalizedRawArgs)
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          preview: "invalid arguments",
          content:
            "Invalid `execute_batch` arguments. Expected `{ code: string, timeoutMs?: number }`."
        }
      }

      const input = decoded.value
      const validated = validateExecuteBatchCode(input.code, input.background)
      if (!validated.ok) {
        return {
          ok: false,
          preview: "invalid batch code",
          content: validated.error
        }
      }

      const timeoutMs = clampExecuteBatchTimeoutMs(input.timeoutMs)
      const availableTools = options.getAvailableTools()
      let anyInnerMutated = false

      const makeToolExecutor =
        (invoker: ExecuteBatchInnerToolInvoker, tool: WorkspaceTool) =>
        (args: unknown): Effect.Effect<Schema.Json, string> => {
          const innerRawArgs =
            typeof args === "string"
              ? args
              : JSON.stringify(args && typeof args === "object" ? args : {})
          return invoker({ tool, rawArgs: innerRawArgs, context }).pipe(
            Effect.flatMap((res) => {
              if (res.mutated) {
                anyInnerMutated = true
              }
              if (!res.ok) {
                return Effect.fail(res.content || `${tool.name} failed`)
              }
              return Effect.succeed(parseInnerContentAsJson(res.content))
            })
          )
        }

      const specs: Array<BatchProgramToolSpec> = []
      for (const tool of availableTools) {
        if (!tool.isEnabled() || BATCH_DISALLOWED_TOOL_NAMES.has(tool.name)) continue
        const target = splitMcpNamespace(tool.name)
        if (BATCH_DISALLOWED_TOOL_NAMES.has(target.name)) continue
        const defaultExec = makeToolExecutor(invokeInnerTool, tool)
        const explicitFullPipelineExec = options.fullPipelineInvokeInnerTool
          ? makeToolExecutor(options.fullPipelineInvokeInnerTool, tool)
          : options.fastPathInvokeInnerTool
            ? defaultExec
            : undefined
        specs.push({
          name: target.name,
          ...(target.namespace ? { namespace: target.namespace } : {}),
          description: tool.description,
          inputSchema: tool.parameters as unknown as Record<string, unknown>,
          readOnly: tool.isReadOnly(),
          execute: defaultExec,
          ...(explicitFullPipelineExec ? { fullPipelineExecute: explicitFullPipelineExec } : {}),
          ...(options.fastPathInvokeInnerTool
            ? { fastPathExecute: makeToolExecutor(options.fastPathInvokeInnerTool, tool) }
            : {})
        })
      }

      const activeHooks = options.getActiveHooks?.()
      const outcome = yield* executeBatchProgram({
        code: validated.code,
        background: input.background,
        timeoutMs,
        maxToolCalls,
        sessionStore,
        sessionId: context.sessionId,
        ...(options.preflightValidator ? { preflightValidator: options.preflightValidator } : {}),
        ...(options.enableConsolidatedPreflight !== undefined
          ? { enableConsolidatedPreflight: options.enableConsolidatedPreflight }
          : {}),
        ...(options.consolidatedPreflightApprover
          ? { consolidatedPreflightApprover: options.consolidatedPreflightApprover }
          : {}),
        ...(options.enforcePreflightScopeBounds !== undefined
          ? { enforcePreflightScopeBounds: options.enforcePreflightScopeBounds }
          : {}),
        ...(activeHooks ? { activeHooks } : {}),
        ...(options.deoptOnTier3Hook !== undefined
          ? { deoptOnTier3Hook: options.deoptOnTier3Hook }
          : {}),
        ...(options.onPostToolUse ? { onPostToolUse: options.onPostToolUse } : {}),
        ...(options.onPostToolUseFailure
          ? { onPostToolUseFailure: options.onPostToolUseFailure }
          : {}),
        ...(options.rollbackRegistry ? { rollbackRegistry: options.rollbackRegistry } : {}),
        ...(options.workspaceCheckpointDir
          ? { workspaceCheckpointDir: options.workspaceCheckpointDir }
          : {}),
        ...(options.modWorker ? { modWorker: options.modWorker } : {}),
        tools: specs
      })

      if (!outcome.ok) {
        return {
          ok: false,
          preview: `batch error (${outcome.errorKind})`,
          content: outcome.text,
          ...(anyInnerMutated ? { mutated: true } : {})
        }
      }

      return {
        ok: true,
        preview: `${outcome.toolCallsCount} inner call${outcome.toolCallsCount === 1 ? "" : "s"}`,
        content: outcome.text,
        ...(anyInnerMutated ? { mutated: true } : {})
      }
    })

  return {
    [EXECUTE_BATCH_TOOL_BRAND]: true,
    name: EXECUTE_BATCH_TOOL_NAME,
    description: EXECUTE_BATCH_DESCRIPTION,
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        code: {
          type: "string",
          description:
            "Plain JavaScript batch program (no markdown fences) calling `await tools.<tool>(args)` or `await tools.<namespace>.<tool>(args)` and returning a compact summary."
        },
        timeoutMs: {
          type: "number",
          description: `Optional wall-clock timeout in ms (clamped to [50, ${EXECUTE_BATCH_MAX_TIMEOUT_MS}], default ${EXECUTE_BATCH_DEFAULT_TIMEOUT_MS}).`
        }
      },
      required: ["code"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => options.isEnabled(),
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(ExecuteBatchArgsJson)(unwrapExecuteBatchRawJsonArgs(raw))
      if (Option.isNone(decoded)) return ""
      const firstLine = decoded.value.code.trim().split("\n")[0] ?? ""
      return firstLine.slice(0, 60)
    },
    executeRaw: (rawArgs, context) =>
      executeWithGate(rawArgs, context, options.defaultInvokeInnerTool),
    executeWithGate
  }
}
