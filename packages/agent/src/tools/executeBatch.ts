// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190/#14815)
/**
 * Canonical Programmatic Multi-Tool Batching (`execute_batch`, #14268 / #14753 / #14780 / #14815).
 *
 * Pure `node:vm` + Effect v4 implementation shared across Psionic Code
 * (`createExecuteBatchWorkspaceTool`, `executeBatchProgram`) and OpenAgents Desktop
 * (`buildExecuteBatchTool`):
 * - Zero external sandbox dependencies;
 * - Hard `<= 120_000 ms` CPU + async wall-clock execution timeout (`background` mode disabled);
 * - Unified `BATCH_DISALLOWED_TOOL_NAMES` (`RC-02`) excluding interactive, plan, worktree,
 *   delegation, and synthetic tools from inner batch execution;
 * - No `Bun.*`, `Deno.*`, `fs`, `process`, `Buffer`, `eval`, or `Function` globals — every
 *   file and MCP call routes through the host's audited inner tool gate.
 */
import nodeModule from "node:module"
import vm from "node:vm"
import { Context, Data, Duration, Effect, Option, Schema } from "effect"

const runBatchBoundary = Effect.runPromiseWith(Context.empty())
import { Tool } from "../engine/pluginContract.ts"
import type { ToolSpillBudget } from "../harness/systemPrompt.ts"
import type { OaHarnessDiagnostics } from "../harness/types.ts"
import type {
  DynamicToolEntry,
  DynamicToolRegistryLike,
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "./workspace/types.ts"

export class ExecuteBatchToolError extends Data.TaggedError("ExecuteBatchToolError")<{
  readonly message: string
}> {}

const extractToolInputJsonSchema = (rawInput: unknown): Record<string, unknown> => {
  if (rawInput === undefined || rawInput === null) {
    return { type: "object", properties: {}, additionalProperties: false }
  }
  if (Schema.isSchema(rawInput)) {
    try {
      const doc = Schema.toJsonSchemaDocument(rawInput as Schema.Top, {
        onExcessProperty: "error"
      })
      if (Object.keys(doc.definitions).length === 0) {
        return doc.schema as unknown as Record<string, unknown>
      }
      return {
        ...(doc.schema as unknown as Record<string, unknown>),
        $defs: doc.definitions
      }
    } catch {
      return { type: "object", additionalProperties: true }
    }
  }
  if (typeof rawInput === "object" && !Array.isArray(rawInput)) {
    const rec = rawInput as Record<string, unknown>
    if ("~standard" in rec) {
      try {
        const std = rec["~standard"] as Record<string, unknown>
        const js = std["jsonSchema"] as
          | Record<string, (opts: { target: string }) => Record<string, unknown>>
          | undefined
        if (typeof js?.["input"] === "function") {
          return js["input"]({ target: "draft-2020-12" })
        }
      } catch {
        // Fall through to generic object schema.
      }
      return { type: "object", additionalProperties: true }
    }
    return rec
  }
  return { type: "object", additionalProperties: true }
}

export const EXECUTE_BATCH_TOOL_NAME = "execute_batch"
export const EXECUTE_BATCH_DEFAULT_TIMEOUT_MS = 60_000
export const EXECUTE_BATCH_MIN_TIMEOUT_MS = 50
export const EXECUTE_BATCH_MAX_TIMEOUT_MS = 120_000
export const EXECUTE_BATCH_MAX_TOOL_CALLS = 64
export const EXECUTE_BATCH_MAX_CHECKPOINTS = 64
export const EXECUTE_BATCH_MAX_SESSION_STORE_BYTES = 1_048_576
export const EXECUTE_BATCH_PREFLIGHT_TIMEOUT_MS = 50
export const EXECUTE_BATCH_MAX_CONSECUTIVE_IDENTICAL_CALLS = 3
export const EXECUTE_BATCH_SEQUENTIAL_READ_WARN_THRESHOLD = 5
export const EXECUTE_BATCH_SPILL_THRESHOLD_CHARS = 12_000
export const EXECUTE_BATCH_SPILL_THRESHOLD_LINES = 600
const MAX_CAPTURED_BATCH_LOGS = 200

const JsonFromStringSchema = Schema.fromJsonString(Schema.Json)
const decodeJsonFromStringOption = Schema.decodeUnknownOption(JsonFromStringSchema)

export const EXECUTE_BATCH_SPILL_BUDGET: ToolSpillBudget = {
  thresholdChars: EXECUTE_BATCH_SPILL_THRESHOLD_CHARS,
  thresholdLines: EXECUTE_BATCH_SPILL_THRESHOLD_LINES,
  targetChars: EXECUTE_BATCH_SPILL_THRESHOLD_CHARS,
  targetLines: 500
}

export const BATCH_DISALLOWED_TOOL_NAMES: ReadonlySet<string> = new Set([
  EXECUTE_BATCH_TOOL_NAME,
  "execute",
  "agent",
  "subagent",
  "get_dynamic_tools",
  "call_dynamic_tool",
  "todowrite",
  "question",
  "ask_user_question",
  "enter_plan_mode",
  "exit_plan_mode",
  "enter_worktree",
  "exit_worktree",
  "synthetic_output",
  "ack_notification"
])

const CODE_FENCE_WRAPPER_RE = /^\s*```(?:javascript|js|typescript|ts)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i
const FORBIDDEN_HOST_GLOBAL_RE = /\b(?:Bun|Deno)\s*\./
const FORBIDDEN_TIMER_POLL_RE =
  /\b(?:setTimeout|setInterval)\s*\(|\bAtomics\s*\.\s*(?:wait|waitAsync)\s*\(/

const maskJsCommentsAndStrings = (src: string): string =>
  src.replace(
    /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|`(?:\\.|[^`\\])*`/g,
    (m) => m.replace(/[^\r\n]/g, " ")
  )

type NodeStripTypeScriptTypesFn = (
  code: string,
  options?: { readonly mode?: "strip" }
) => string

const getNodeStripTypeScriptTypes = (): NodeStripTypeScriptTypesFn | undefined => {
  const candidate = (
    nodeModule as unknown as { readonly stripTypeScriptTypes?: unknown }
  ).stripTypeScriptTypes
  return typeof candidate === "function" ? (candidate as NodeStripTypeScriptTypesFn) : undefined
}

const TS_WRAPPER_PREFIX = "async function __oa_batch__() {\n"
const TS_WRAPPER_SUFFIX = "\n}"

export type StripBatchTypeScriptResult =
  | { readonly ok: true; readonly code: string }
  | {
      readonly ok: false
      readonly errorKind: "ValidationError" | "SyntaxError"
      readonly error: string
    }

export const stripBatchTypeScriptSyntax = (code: string): StripBatchTypeScriptResult => {
  const stripFn = getNodeStripTypeScriptTypes()
  if (!stripFn) {
    return { ok: true, code }
  }
  const wrapped = `${TS_WRAPPER_PREFIX}${code}${TS_WRAPPER_SUFFIX}`
  try {
    const strippedWrapped = stripFn(wrapped, { mode: "strip" })
    const inner = strippedWrapped.slice(
      TS_WRAPPER_PREFIX.length,
      strippedWrapped.length - TS_WRAPPER_SUFFIX.length
    )
    return { ok: true, code: inner }
  } catch (err) {
    const errCode =
      err && typeof err === "object" && typeof (err as { readonly code?: unknown }).code === "string"
        ? (err as { readonly code: string }).code
        : ""
    const rawMsg = err instanceof Error ? err.message : String(err)
    if (errCode === "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX") {
      return {
        ok: false,
        errorKind: "ValidationError",
        error: `Unsupported non-erasable TypeScript syntax in execute_batch (enum, namespace, and parameter properties are disallowed in strip-only mode): ${rawMsg}`
      }
    }
    return {
      ok: false,
      errorKind: "SyntaxError",
      error: rawMsg
    }
  }
}

export const clampExecuteBatchTimeoutMs = (rawTimeoutMs?: number | undefined): number => {
  if (typeof rawTimeoutMs !== "number" || !Number.isFinite(rawTimeoutMs)) {
    return EXECUTE_BATCH_DEFAULT_TIMEOUT_MS
  }
  return Math.max(
    EXECUTE_BATCH_MIN_TIMEOUT_MS,
    Math.min(EXECUTE_BATCH_MAX_TIMEOUT_MS, Math.floor(rawTimeoutMs))
  )
}

export const validateExecuteBatchCode = (
  rawCode: unknown,
  rawBackground?: unknown
): { readonly ok: true; readonly code: string } | { readonly ok: false; readonly error: string } => {
  if (rawBackground === true) {
    return {
      ok: false,
      error:
        "Refused: `background: true` is disabled on `openagents.execute_batch`. Batch programs run synchronously within the hard <= 120000ms timeout."
    }
  }
  if (typeof rawCode !== "string") {
    return { ok: false, error: "`code` must be a non-empty JavaScript string." }
  }
  const fenceMatch = CODE_FENCE_WRAPPER_RE.exec(rawCode)
  const unwrapped = (fenceMatch ? fenceMatch[1]! : rawCode).trim()
  if (unwrapped.length === 0) {
    return { ok: false, error: "`code` must be a non-empty JavaScript string." }
  }
  const masked = maskJsCommentsAndStrings(unwrapped)
  if (FORBIDDEN_HOST_GLOBAL_RE.test(masked)) {
    return {
      ok: false,
      error:
        "Refused: direct `Bun.*` / `Deno.*` host APIs are disabled in `openagents.execute_batch` so every file and MCP call passes through OpenAgents permission, TCC, lock, and receipt hooks. Invoke `await tools.read(...)`, `await tools.grep(...)`, or `await tools.<namespace>.<tool>(...)` instead."
    }
  }
  if (FORBIDDEN_TIMER_POLL_RE.test(masked)) {
    return {
      ok: false,
      error:
        "Refused: sleep, timer, and busy-wait polling (`setTimeout`, `setInterval`, `Atomics.wait`) are disabled in `openagents.execute_batch`. Perform bounded direct `await tools.*(...)` calls and return immediately."
    }
  }
  return { ok: true, code: unwrapped }
}

export function parseInnerContentAsJson(content: string): Schema.Json {
  const trimmed = content.trim()
  if (trimmed.length === 0) return ""
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    return Option.getOrElse(decodeJsonFromStringOption(trimmed), () => content)
  }
  return content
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

export interface BatchSessionStore {
  get(key: string): string | undefined
  set(key: string, jsonValue: string): void
  delete(key: string): boolean
  entries(): IterableIterator<[string, string]>
}

export const createBatchSessionStore = (): BatchSessionStore => new Map<string, string>()

export const TAINT_SENTINEL = "__OA_TAINT__"
export const isTaintedSymbol: unique symbol = Symbol("oa.taint")
const MAX_TAINT_ITERATOR_DEPTH = 3
const MAX_TAINT_CALLBACK_DEPTH = 6

export const createTaintValue = (depth = 0): unknown => {
  const cappedDepth = Math.min(depth, MAX_TAINT_CALLBACK_DEPTH + 1)
  function taintCallable(): unknown {
    return createTaintValue(cappedDepth + 1)
  }
  const proxy: unknown = new Proxy(taintCallable, {
    apply() {
      return createTaintValue(cappedDepth + 1)
    },
    construct() {
      return createTaintValue(cappedDepth + 1) as object
    },
    get(_target, prop) {
      if (prop === isTaintedSymbol) return true
      if (prop === "then") return undefined
      if (prop === "toJSON") return () => TAINT_SENTINEL
      if (prop === "toString" || prop === "valueOf") return () => TAINT_SENTINEL
      if (prop === Symbol.toPrimitive) {
        return (hint?: string) => (hint === "number" ? 0 : TAINT_SENTINEL)
      }
      if (prop === Symbol.iterator) {
        return function* () {
          if (cappedDepth <= MAX_TAINT_ITERATOR_DEPTH) {
            yield createTaintValue(cappedDepth + 1)
          }
        }
      }
      if (prop === "length" || prop === "size") {
        return cappedDepth <= MAX_TAINT_ITERATOR_DEPTH ? 1 : 0
      }
      if (prop === "map" || prop === "filter" || prop === "flatMap") {
        if (cappedDepth > MAX_TAINT_CALLBACK_DEPTH) {
          return () => []
        }
        return (fn?: unknown, thisArg?: unknown) => {
          const item = createTaintValue(cappedDepth + 1)
          if (typeof fn !== "function") return [item]
          if (prop === "filter") {
            const keep = (fn as (v: unknown, idx: number, arr: unknown[]) => unknown).call(
              thisArg,
              item,
              0,
              [item]
            )
            return keep ? [item] : []
          }
          const mapped = (fn as (v: unknown, idx: number, arr: unknown[]) => unknown).call(
            thisArg,
            item,
            0,
            [item]
          )
          return prop === "flatMap" && Array.isArray(mapped) ? mapped : [mapped]
        }
      }
      if (prop === "forEach") {
        return (fn?: unknown, thisArg?: unknown) => {
          if (cappedDepth <= MAX_TAINT_CALLBACK_DEPTH && typeof fn === "function") {
            const item = createTaintValue(cappedDepth + 1)
            ;(fn as (v: unknown, idx: number, arr: unknown[]) => void).call(thisArg, item, 0, [
              item
            ])
          }
        }
      }
      return createTaintValue(cappedDepth + 1)
    }
  })
  return proxy
}

export const isTaintedValue = (value: unknown, seen: Set<unknown> = new Set()): boolean => {
  if (value === null || value === undefined) return false
  if (typeof value === "string") return value.includes(TAINT_SENTINEL)
  if (typeof value !== "object" && typeof value !== "function") return false
  if ((value as Record<symbol, unknown>)[isTaintedSymbol] === true) return true
  if (seen.has(value)) return false
  seen.add(value)
  if (Array.isArray(value)) {
    return value.some((item) => isTaintedValue(item, seen))
  }
  return Object.values(value as Record<string, unknown>).some((v) => isTaintedValue(v, seen))
}

export interface BatchPreflightCall {
  readonly toolKey: string
  readonly name: string
  readonly namespace: string
  readonly args: unknown
  readonly tainted: boolean
}

export interface BatchPreflightResult {
  readonly completed: boolean
  readonly calls: ReadonlyArray<BatchPreflightCall>
  readonly abortedError?: string | undefined
}

export type BatchPreflightValidationDecision =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string }

export type BatchPreflightValidator = (
  call: BatchPreflightCall
) => BatchPreflightValidationDecision | Effect.Effect<BatchPreflightValidationDecision>

export interface BatchProgramToolSpec {
  readonly name: string
  readonly namespace?: string | undefined
  readonly description: string
  readonly inputSchema: Record<string, unknown>
  readonly readOnly?: boolean | undefined
  readonly execute: (args: unknown) => Effect.Effect<Schema.Json, string>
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
    }
  | {
      readonly ok: false
      readonly text: string
      readonly errorKind: string
      readonly toolCallsCount: number
      readonly toolsInvoked: ReadonlyArray<string>
      readonly checkpoints: ReadonlyArray<BatchCheckpoint>
      readonly warnings: ReadonlyArray<string>
    }

const VM_HARDEN_REALM_SNIPPET = `
  for (const blockedGlobal of ["WebAssembly", "SharedArrayBuffer", "Atomics"]) {
    try {
      Object.defineProperty(globalThis, blockedGlobal, {
        value: undefined,
        writable: false,
        configurable: false,
        enumerable: false
      });
    } catch {}
  }
  const OrigArrayBuffer = globalThis.ArrayBuffer;
  if (typeof OrigArrayBuffer === "function") {
    const GuardedArrayBuffer = new Proxy(OrigArrayBuffer, {
      construct(target, argList, newTarget) {
        const opts = argList[1];
        if (opts !== undefined && opts !== null && typeof opts === "object" && "maxByteLength" in opts) {
          throw new RangeError("Resizable ArrayBuffer (maxByteLength) is disabled in execute_batch.");
        }
        return Reflect.construct(target, [argList[0]], newTarget === GuardedArrayBuffer ? target : newTarget);
      }
    });
    Object.defineProperty(globalThis, "ArrayBuffer", {
      value: GuardedArrayBuffer,
      writable: false,
      configurable: false
    });
  }
  const refuseTimer = (fnName) => () => {
    const err = new Error("Refused: '" + fnName + "' polling/sleep is disabled in execute_batch.");
    err.name = "ValidationError";
    throw err;
  };
  Object.defineProperty(globalThis, "setTimeout", { value: refuseTimer("setTimeout"), writable: false, configurable: false });
  Object.defineProperty(globalThis, "setInterval", { value: refuseTimer("setInterval"), writable: false, configurable: false });
`

const DRY_RUN_BOOTSTRAP_SOURCE = `(function(recordCall, specJson, sessionLoad, maxCalls) {
  ${VM_HARDEN_REALM_SNIPPET}
  const specList = JSON.parse(specJson);
  const taintBrand = Symbol("oa.vm.taint");
  const makeTaint = (depth) => {
    const d = Math.min(depth, 7);
    function taintFn() { return makeTaint(d + 1); }
    return new Proxy(taintFn, {
      apply() { return makeTaint(d + 1); },
      construct() { return makeTaint(d + 1); },
      get(_t, prop) {
        if (prop === taintBrand) return true;
        if (prop === "then") return undefined;
        if (prop === "toJSON" || prop === "toString" || prop === "valueOf") return () => "__OA_TAINT__";
        if (prop === Symbol.toPrimitive) return (hint) => (hint === "number" ? 0 : "__OA_TAINT__");
        if (prop === Symbol.iterator) {
          return function* () { if (d <= 3) yield makeTaint(d + 1); };
        }
        if (prop === "length" || prop === "size") return d <= 3 ? 1 : 0;
        if (prop === "map" || prop === "filter" || prop === "flatMap") {
          if (d > 6) return () => [];
          return (fn, thisArg) => {
            const item = makeTaint(d + 1);
            if (typeof fn !== "function") return [item];
            if (prop === "filter") return fn.call(thisArg, item, 0, [item]) ? [item] : [];
            const mapped = fn.call(thisArg, item, 0, [item]);
            return prop === "flatMap" && Array.isArray(mapped) ? mapped : [mapped];
          };
        }
        if (prop === "forEach") {
          return (fn, thisArg) => {
            if (d <= 6 && typeof fn === "function") fn.call(thisArg, makeTaint(d + 1), 0, []);
          };
        }
        return makeTaint(d + 1);
      }
    });
  };
  const checkTainted = (val, seen) => {
    if (val === null || val === undefined) return false;
    if (typeof val === "string") return val.includes("__OA_TAINT__");
    if (typeof val !== "object" && typeof val !== "function") return false;
    if (val[taintBrand] === true) return true;
    if (seen.has(val)) return false;
    seen.add(val);
    if (Array.isArray(val)) return val.some((x) => checkTainted(x, seen));
    return Object.values(val).some((x) => checkTainted(x, seen));
  };
  let seenCalls = 0;
  const makeUnknownProxy = (scopeLabel, target, knownNames) =>
    new Proxy(target, {
      get(obj, prop) {
        if (typeof prop !== "string" || prop in obj || prop === "then") return obj[prop];
        return async () => {
          const hint = knownNames.length > 0 ? " Available: " + knownNames.join(", ") : "";
          const err = new Error("Unknown batch tool '" + scopeLabel + prop + "'." + hint);
          err.name = "UnknownToolError";
          throw err;
        };
      }
    });
  const rootTools = Object.create(null);
  const nsMap = Object.create(null);
  for (let i = 0; i < specList.length; i++) {
    const s = specList[i];
    const invoke = async (args) => {
      if (seenCalls >= maxCalls) {
        const err = new Error("Exceeded maximum preflight tool call limit.");
        err.name = "ToolCallLimitExceeded";
        throw err;
      }
      seenCalls += 1;
      const tainted = checkTainted(args, new Set());
      let jsonArgs = "{}";
      try {
        const raw = args === undefined ? "{}" : JSON.stringify(args);
        jsonArgs = raw === undefined ? "{}" : raw;
      } catch {
        jsonArgs = "{}";
      }
      recordCall(s.key, s.name, s.namespace, jsonArgs, tainted || jsonArgs.includes("__OA_TAINT__"));
      return makeTaint(0);
    };
    if (s.namespace) {
      if (!nsMap[s.namespace]) nsMap[s.namespace] = Object.create(null);
      nsMap[s.namespace][s.name] = invoke;
    } else {
      rootTools[s.name] = invoke;
    }
  }
  for (const ns of Object.keys(nsMap)) {
    rootTools[ns] = makeUnknownProxy("tools." + ns + ".", Object.freeze(nsMap[ns]), Object.keys(nsMap[ns]));
  }
  globalThis.tools = makeUnknownProxy("tools.", Object.freeze(rootTools), Object.keys(rootTools));
  globalThis.search = async (query) => {
    const q = typeof query === "string" ? query.trim().toLowerCase() : "";
    return specList
      .filter((s) => !q || s.key.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
      .map((s) => ({ tool: s.key, description: s.description }));
  };
  globalThis.checkpoint = (_label, summary) => summary;
  globalThis.store = (_key, value) => value;
  globalThis.load = (key) => {
    const raw = sessionLoad(String(key));
    return raw === undefined ? undefined : JSON.parse(raw);
  };
  globalThis.console = Object.freeze({ log: () => {}, info: () => {}, warn: () => {}, error: () => {} });
})`

const VM_BOOTSTRAP_SOURCE = `(function(scheduleHostCall, hostLog, hostCheckpoint, hostStore, hostLoad, specJson) {
  ${VM_HARDEN_REALM_SNIPPET}
  const specList = JSON.parse(specJson);
  const deliveryQueue = [];
  const makeUnknownProxy = (scopeLabel, target, knownNames) =>
    new Proxy(target, {
      get(obj, prop) {
        if (typeof prop !== "string" || prop in obj || prop === "then") {
          return obj[prop];
        }
        return async () => {
          const hint = knownNames.length > 0 ? " Available: " + knownNames.join(", ") : "";
          const err = new Error("Unknown batch tool '" + scopeLabel + prop + "'." + hint);
          err.name = "UnknownToolError";
          throw err;
        };
      }
    });

  const rootTools = Object.create(null);
  const nsMap = Object.create(null);
  for (let i = 0; i < specList.length; i++) {
    const s = specList[i];
    const invoke = async (args) => {
      const payload = args === undefined ? "{}" : JSON.stringify(args);
      const rawRes = await new Promise((resolve) => {
        scheduleHostCall(s.key, payload === undefined ? "{}" : payload, resolve);
      });
      const parsed = JSON.parse(rawRes);
      if (!parsed.ok) {
        const err = new Error(parsed.message);
        err.name = parsed.kind || "ToolExecutionError";
        throw err;
      }
      return parsed.value;
    };
    if (s.namespace) {
      if (!nsMap[s.namespace]) nsMap[s.namespace] = Object.create(null);
      nsMap[s.namespace][s.name] = invoke;
    } else {
      rootTools[s.name] = invoke;
    }
  }
  for (const ns of Object.keys(nsMap)) {
    const frozenNs = Object.freeze(nsMap[ns]);
    rootTools[ns] = makeUnknownProxy("tools." + ns + ".", frozenNs, Object.keys(nsMap[ns]));
  }
  const frozenRoot = Object.freeze(rootTools);
  globalThis.tools = makeUnknownProxy("tools.", frozenRoot, Object.keys(rootTools));
  globalThis.search = async (query) => {
    const q = typeof query === "string" ? query.trim().toLowerCase() : "";
    return specList
      .filter((s) => !q || s.key.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
      .map((s) => ({ tool: s.key, description: s.description }));
  };
  globalThis.checkpoint = (label, summary) => {
    if (typeof label !== "string" || label.trim().length === 0) {
      throw new TypeError("checkpoint(label, summary?) requires a non-empty string label.");
    }
    const serialized = summary === undefined ? "" : (JSON.stringify(summary) ?? "");
    hostCheckpoint(label.trim(), serialized);
    return summary;
  };
  globalThis.store = (key, value) => {
    if (typeof key !== "string" || key.trim().length === 0) {
      throw new TypeError("store(key, value) requires a non-empty string key.");
    }
    const serialized = JSON.stringify(value === undefined ? null : value);
    if (serialized === undefined) {
      throw new TypeError("store(key, value) requires a JSON-serializable value.");
    }
    const storeRes = JSON.parse(hostStore(key, serialized));
    if (!storeRes.ok) {
      const err = new RangeError(storeRes.message);
      err.name = "SessionStoreQuotaExceeded";
      throw err;
    }
    return value;
  };
  globalThis.load = (key) => {
    if (typeof key !== "string" || key.trim().length === 0) return undefined;
    const raw = hostLoad(key);
    return raw === undefined ? undefined : JSON.parse(raw);
  };
  const fmt = (args) =>
    args.map((a) => (typeof a === "string" ? a : JSON.stringify(a) ?? String(a))).join(" ");
  globalThis.console = Object.freeze({
    log: (...a) => hostLog(fmt(a)),
    info: (...a) => hostLog(fmt(a)),
    warn: (...a) => hostLog("[warn] " + fmt(a)),
    error: (...a) => hostLog("[error] " + fmt(a))
  });
  Object.defineProperty(globalThis, "__oaDrainDeliveries", {
    value: () => {
      while (deliveryQueue.length > 0) {
        const next = deliveryQueue.shift();
        next.cb(next.rawRes);
      }
    },
    writable: false,
    configurable: false,
    enumerable: false
  });
  return (cb, rawRes) => {
    deliveryQueue.push({ cb, rawRes });
  };
})`

const isVmTimeoutError = (err: unknown): boolean => {
  if (!err || typeof err !== "object") return false
  const code = (err as { readonly code?: unknown }).code
  if (code === "ERR_SCRIPT_EXECUTION_TIMEOUT") return true
  const msg = err instanceof Error ? err.message : String(err)
  return msg.includes("Script execution timed out")
}

const classifyBatchError = (err: unknown): { readonly kind: string; readonly message: string } => {
  if (isVmTimeoutError(err)) {
    return { kind: "TimeoutExceeded", message: "Script execution timed out." }
  }
  if (err && typeof err === "object") {
    const rawName =
      typeof (err as { readonly name?: unknown }).name === "string"
        ? (err as { readonly name: string }).name
        : ""
    const rawMsg =
      typeof (err as { readonly message?: unknown }).message === "string"
        ? (err as { readonly message: string }).message
        : String(err)
    if (
      rawName === "ToolCallLimitExceeded" ||
      rawName === "ToolExecutionError" ||
      rawName === "UnknownToolError" ||
      rawName === "PollingLoopDetected" ||
      rawName === "PreflightPolicyError" ||
      rawName === "SessionStoreQuotaExceeded" ||
      rawName === "ValidationError" ||
      rawName === "SyntaxError" ||
      rawName === "EvalError"
    ) {
      return { kind: rawName, message: rawMsg }
    }
    return { kind: rawName || "RuntimeError", message: rawMsg }
  }
  return { kind: "RuntimeError", message: String(err) }
}

const KNOWN_READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set([
  "read",
  "read_file",
  "read_pdf",
  "grep",
  "glob",
  "ls",
  "list",
  "search",
  "find",
  "status",
  "get",
  "hover",
  "definition",
  "references",
  "symbols",
  "diagnostics"
])

const inferToolSpecReadOnly = (spec: BatchProgramToolSpec): boolean => {
  if (typeof spec.readOnly === "boolean") return spec.readOnly
  if (spec.namespace === "lsp") return true
  return KNOWN_READ_ONLY_TOOL_NAMES.has(spec.name)
}

const canonicalizeJsonValue = (val: unknown): unknown => {
  if (val === null || typeof val !== "object") return val
  if (Array.isArray(val)) return val.map(canonicalizeJsonValue)
  const rec = val as Record<string, unknown>
  const sortedKeys = Object.keys(rec).sort()
  const out: Record<string, unknown> = {}
  for (const k of sortedKeys) {
    out[k] = canonicalizeJsonValue(rec[k])
  }
  return out
}

const decodeAndCanonicalizeArgs = (
  jsonArgs: string
): { readonly parsed: unknown; readonly canonical: string } => {
  if (!jsonArgs || jsonArgs.trim().length === 0) {
    return { parsed: {}, canonical: "{}" }
  }
  const decoded = decodeJsonFromStringOption(jsonArgs)
  if (Option.isNone(decoded)) {
    return { parsed: {}, canonical: "{}" }
  }
  const parsed = decoded.value
  const canonical = JSON.stringify(canonicalizeJsonValue(parsed)) ?? "{}"
  return { parsed, canonical }
}

const computeSessionStoreBytes = (
  store: BatchSessionStore,
  nextKey: string,
  nextJsonVal: string
): number => {
  let total = Buffer.byteLength(nextKey, "utf8") + Buffer.byteLength(nextJsonVal, "utf8")
  for (const [k, v] of store.entries()) {
    if (k === nextKey) continue
    total += Buffer.byteLength(k, "utf8") + Buffer.byteLength(v, "utf8")
  }
  return total
}

const formatBatchSuccessText = (value: unknown, logs: ReadonlyArray<string>): string => {
  const valStr =
    typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? String(value))
  const logsBlock = logs.length > 0 ? `Logs:\n${logs.join("\n")}` : ""
  return [valStr, logsBlock].filter((s) => s.length > 0).join("\n\n")
}

export const formatBatchFailureText = (
  kind: string,
  message: string,
  admittedCalls: ReadonlyArray<string>,
  checkpoints: ReadonlyArray<BatchCheckpoint> = []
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
  return `[execute_batch ${kind}] ${message}${checkpointsNote}${completedNote}`
}

export const dryRunPreflightBatchProgram = (
  input: Pick<
    ExecuteBatchProgramInput,
    | "code"
    | "background"
    | "tools"
    | "maxToolCalls"
    | "sessionStore"
    | "preflightTimeoutMs"
  >
): Effect.Effect<BatchPreflightResult> =>
  Effect.gen(function* () {
    const validated = validateExecuteBatchCode(input.code, input.background)
    if (!validated.ok) {
      return { completed: false, calls: [], abortedError: validated.error }
    }
    const stripped = stripBatchTypeScriptSyntax(validated.code)
    if (!stripped.ok) {
      return { completed: false, calls: [], abortedError: stripped.error }
    }

    const preflightTimeoutMs = Math.max(
      10,
      Math.min(500, Math.floor(input.preflightTimeoutMs ?? EXECUTE_BATCH_PREFLIGHT_TIMEOUT_MS))
    )
    const maxCalls = Math.max(
      1,
      Math.min(
        EXECUTE_BATCH_MAX_TOOL_CALLS,
        Math.floor(input.maxToolCalls ?? EXECUTE_BATCH_MAX_TOOL_CALLS)
      )
    )

    let preflightScript: vm.Script
    try {
      preflightScript = new vm.Script(`(async () => {\n${stripped.code}\n})()`, {
        filename: "execute_batch_preflight.js",
        lineOffset: -1
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return { completed: false, calls: [], abortedError: msg }
    }

    const serializableSpecs: Array<{
      readonly key: string
      readonly name: string
      readonly namespace: string
      readonly description: string
    }> = []
    for (const spec of input.tools) {
      if (BATCH_DISALLOWED_TOOL_NAMES.has(spec.name)) continue
      const ns = spec.namespace?.trim() ?? ""
      const key = ns.length > 0 ? `${ns}.${spec.name}` : spec.name
      serializableSpecs.push({
        key,
        name: spec.name,
        namespace: ns,
        description: spec.description
      })
    }

    const calls: Array<BatchPreflightCall> = []
    const recordCall = (
      toolKey: string,
      name: string,
      namespace: string,
      jsonArgs: string,
      tainted: boolean
    ): void => {
      const { parsed } = decodeAndCanonicalizeArgs(jsonArgs)
      calls.push({
        toolKey,
        name,
        namespace,
        args: parsed,
        tainted: tainted || isTaintedValue(parsed)
      })
    }

    const sessionLoad = (key: string): string | undefined => input.sessionStore?.get(key)

    const ctx = vm.createContext(Object.create(null), {
      codeGeneration: { strings: false, wasm: false }
    })
    const bootstrapFn = new vm.Script(DRY_RUN_BOOTSTRAP_SOURCE).runInContext(ctx) as (
      rec: typeof recordCall,
      specJson: string,
      loadFn: typeof sessionLoad,
      limit: number
    ) => void
    bootstrapFn(recordCall, JSON.stringify(serializableSpecs), sessionLoad, maxCalls)

    const dryRunAttempt = yield* Effect.tryPromise({
      try: async () => {
        const rawPromise = preflightScript.runInContext(ctx, { timeout: preflightTimeoutMs })
        await Promise.resolve(rawPromise)
      },
      catch: (err) => (err instanceof Error ? err.message : String(err))
    }).pipe(Effect.result, Effect.timeoutOption(Duration.millis(preflightTimeoutMs)))

    if (dryRunAttempt._tag === "None") {
      return {
        completed: false,
        calls,
        abortedError: `Preflight dry-run timed out after ${preflightTimeoutMs}ms.`
      }
    }
    if (dryRunAttempt.value._tag === "Failure") {
      return {
        completed: false,
        calls,
        abortedError: dryRunAttempt.value.failure
      }
    }
    return { completed: true, calls }
  })

export const preflightBatchScript = dryRunPreflightBatchProgram

const DRAIN_DELIVERIES_SCRIPT = new vm.Script("__oaDrainDeliveries()")
const ENTRY_INVOKE_SCRIPT = new vm.Script("__oaStartBatch()")

export const executeBatchProgram = (
  input: ExecuteBatchProgramInput
): Effect.Effect<ExecuteBatchProgramOutcome> =>
  Effect.gen(function* () {
    const validated = validateExecuteBatchCode(input.code, input.background)
    if (!validated.ok) {
      const out: ExecuteBatchProgramOutcome = {
        ok: false,
        text: validated.error,
        errorKind: "ValidationError",
        toolCallsCount: 0,
        toolsInvoked: [],
        checkpoints: [],
        warnings: []
      }
      return out
    }

    const stripped = stripBatchTypeScriptSyntax(validated.code)
    if (!stripped.ok) {
      const out: ExecuteBatchProgramOutcome = {
        ok: false,
        text: formatBatchFailureText(stripped.errorKind, stripped.error, [], []),
        errorKind: stripped.errorKind,
        toolCallsCount: 0,
        toolsInvoked: [],
        checkpoints: [],
        warnings: []
      }
      return out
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

    let userFactoryScript: vm.Script
    try {
      userFactoryScript = new vm.Script(
        `(function(onOk, onErr) { (async () => {\n${stripped.code}\n})().then(onOk, onErr); })`,
        {
          filename: "execute_batch.js",
          lineOffset: -1
        }
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const out: ExecuteBatchProgramOutcome = {
        ok: false,
        text: formatBatchFailureText("SyntaxError", msg, [], []),
        errorKind: "SyntaxError",
        toolCallsCount: 0,
        toolsInvoked: [],
        checkpoints: [],
        warnings: []
      }
      return out
    }

    if (input.preflightValidator) {
      const preflight = yield* dryRunPreflightBatchProgram(input)
      for (const call of preflight.calls) {
        if (call.tainted) continue
        const rawDecision = input.preflightValidator(call)
        const decision = Effect.isEffect(rawDecision) ? yield* rawDecision : rawDecision
        if (!decision.ok) {
          const out: ExecuteBatchProgramOutcome = {
            ok: false,
            text: formatBatchFailureText("PreflightPolicyError", decision.reason, [], []),
            errorKind: "PreflightPolicyError",
            toolCallsCount: 0,
            toolsInvoked: [],
            checkpoints: [],
            warnings: []
          }
          return out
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

    const sessionStore = input.sessionStore ?? createBatchSessionStore()
    const admittedCalls: Array<string> = []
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

    const getRemainingCpuSliceMs = (): number => Math.max(5, Math.ceil(cpuBudgetMs - usedCpuMs))

    const hostLog = (line: string): void => {
      if (logs.length < MAX_CAPTURED_BATCH_LOGS) {
        logs.push(String(line))
      }
    }

    const hostCheckpoint = (label: string, summaryJson: string): void => {
      if (checkpoints.length >= EXECUTE_BATCH_MAX_CHECKPOINTS) return
      const summaryVal =
        summaryJson.length > 0
          ? Option.getOrUndefined(decodeJsonFromStringOption(summaryJson))
          : undefined
      checkpoints.push({
        label,
        ...(summaryVal !== undefined ? { summary: summaryVal } : {}),
        toolCallsAtCheckpoint: admittedCalls.length
      })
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
      if (abortController.signal.aborted) {
        return JSON.stringify({
          ok: false,
          kind: "TimeoutExceeded",
          message: `Batch execution exceeded hard timeout of ${timeoutMs}ms.`
        })
      }
      const spec = dispatchMap.get(key)
      if (!spec) {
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
        return JSON.stringify({
          ok: false,
          kind: "PollingLoopDetected",
          message: `Refused (BusyPollError / PollingLoopDetected): '${key}' was invoked ${consecutiveIdenticalCount} consecutive times with identical arguments. Polling loops are disallowed inside execute_batch; return current status to the caller instead.`
        })
      }

      if (admittedCalls.length >= maxToolCalls) {
        return JSON.stringify({
          ok: false,
          kind: "ToolCallLimitExceeded",
          message: `Exceeded maximum inner tool call limit of ${maxToolCalls}.`
        })
      }

      if (inFlightCalls > 0) {
        sawConcurrentCalls = true
        sequentialReadOnlyStreak = 0
      } else if (inferToolSpecReadOnly(spec)) {
        sequentialReadOnlyStreak += 1
        if (sequentialReadOnlyStreak > maxSequentialReadOnlyStreak) {
          maxSequentialReadOnlyStreak = sequentialReadOnlyStreak
        }
      } else {
        sequentialReadOnlyStreak = 0
      }

      admittedCalls.push(key)
      inFlightCalls += 1
      try {
        const exit = await runBatchBoundary(spec.execute(parsedArgs ?? {}).pipe(Effect.result), {
          signal: abortController.signal
        })
        if (exit._tag === "Failure") {
          return JSON.stringify({
            ok: false,
            kind: "ToolExecutionError",
            message: String(exit.failure)
          })
        }
        return JSON.stringify({
          ok: true,
          value: exit.success ?? null
        })
      } finally {
        inFlightCalls = Math.max(0, inFlightCalls - 1)
      }
    }

    const ctx = vm.createContext(Object.create(null), {
      codeGeneration: { strings: false, wasm: false },
      microtaskMode: "afterEvaluate"
    })

    let settleBatch: ((outcome: { readonly ok: true; readonly val: unknown } | { readonly ok: false; readonly err: unknown }) => void) | null = null

    const enqueueDelivery = (new vm.Script(VM_BOOTSTRAP_SOURCE).runInContext(ctx) as (
      scheduleCall: (key: string, payload: string, resolve: (raw: string) => void) => void,
      log: typeof hostLog,
      checkpointFn: typeof hostCheckpoint,
      storeFn: typeof hostStore,
      loadFn: typeof hostLoad,
      specJson: string
    ) => (cb: (raw: string) => void, rawRes: string) => void)(
      (key, payload, resolve) => {
        void runHostCall(key, payload).then(
          (rawRes) => {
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
            enqueueDelivery(resolve, rawRes)
            const t0 = performance.now()
            try {
              DRAIN_DELIVERIES_SCRIPT.runInContext(ctx, { timeout: getRemainingCpuSliceMs() })
              usedCpuMs += performance.now() - t0
            } catch (err) {
              usedCpuMs += performance.now() - t0
              settleBatch?.({ ok: false, err })
            }
          },
          (err) => {
            settleBatch?.({ ok: false, err })
          }
        )
      },
      hostLog,
      hostCheckpoint,
      hostStore,
      hostLoad,
      JSON.stringify(serializableSpecs)
    )

    const runEffect = Effect.tryPromise({
      try: async () => {
        const rawVal = await new Promise<unknown>((resolve, reject) => {
          let settled = false
          settleBatch = (outcome) => {
            if (settled) return
            settled = true
            if (outcome.ok) {
              resolve(outcome.val)
            } else {
              reject(outcome.err)
            }
          }
          const runnerFn = userFactoryScript.runInContext(ctx, {
            timeout: getRemainingCpuSliceMs()
          }) as (onOk: (val: unknown) => void, onErr: (err: unknown) => void) => void
          Object.defineProperty(ctx, "__oaStartBatch", {
            value: () =>
              runnerFn(
                (v) => settleBatch?.({ ok: true, val: v }),
                (e) => settleBatch?.({ ok: false, err: e })
              ),
            writable: false,
            configurable: true,
            enumerable: false
          })
          const t0 = performance.now()
          try {
            ENTRY_INVOKE_SCRIPT.runInContext(ctx, { timeout: getRemainingCpuSliceMs() })
            usedCpuMs += performance.now() - t0
          } catch (err) {
            usedCpuMs += performance.now() - t0
            settleBatch({ ok: false, err })
          }
        })
        if (
          rawVal === undefined ||
          rawVal === null ||
          typeof rawVal === "string" ||
          typeof rawVal === "number" ||
          typeof rawVal === "boolean"
        ) {
          return rawVal
        }
        const serialized = JSON.stringify(rawVal)
        if (serialized === undefined) return undefined
        return Option.getOrUndefined(decodeJsonFromStringOption(serialized))
      },
      catch: (err) => classifyBatchError(err)
    }).pipe(
      Effect.ensuring(Effect.sync(() => abortController.abort())),
      Effect.result,
      Effect.timeoutOption(Duration.millis(timeoutMs))
    )

    const timed = yield* runEffect
    if (
      maxSequentialReadOnlyStreak >= EXECUTE_BATCH_SEQUENTIAL_READ_WARN_THRESHOLD &&
      !sawConcurrentCalls
    ) {
      const hint = `[hint] Detected ${maxSequentialReadOnlyStreak} sequential read-only tool calls without concurrency; wrap independent reads in \`await Promise.all([...])\` or \`await Promise.allSettled([...])\` to reduce batch latency.`
      warnings.push(hint)
      hostLog(hint)
    }

    if (timed._tag === "None") {
      abortController.abort()
      const msg = `Batch execution exceeded hard timeout of ${timeoutMs}ms (max ${EXECUTE_BATCH_MAX_TIMEOUT_MS}ms).`
      const out: ExecuteBatchProgramOutcome = {
        ok: false,
        text: formatBatchFailureText("TimeoutExceeded", msg, admittedCalls, checkpoints),
        errorKind: "TimeoutExceeded",
        toolCallsCount: admittedCalls.length,
        toolsInvoked: [...admittedCalls],
        checkpoints: [...checkpoints],
        warnings: [...warnings]
      }
      return out
    }

    const res = timed.value
    if (res._tag === "Failure") {
      if (res.failure.kind === "TimeoutExceeded") {
        const msg = `Batch execution exceeded hard timeout of ${timeoutMs}ms (max ${EXECUTE_BATCH_MAX_TIMEOUT_MS}ms).`
        const out: ExecuteBatchProgramOutcome = {
          ok: false,
          text: formatBatchFailureText("TimeoutExceeded", msg, admittedCalls, checkpoints),
          errorKind: "TimeoutExceeded",
          toolCallsCount: admittedCalls.length,
          toolsInvoked: [...admittedCalls],
          checkpoints: [...checkpoints],
          warnings: [...warnings]
        }
        return out
      }
      const out: ExecuteBatchProgramOutcome = {
        ok: false,
        text: formatBatchFailureText(
          res.failure.kind,
          res.failure.message,
          admittedCalls,
          checkpoints
        ),
        errorKind: res.failure.kind,
        toolCallsCount: admittedCalls.length,
        toolsInvoked: [...admittedCalls],
        checkpoints: [...checkpoints],
        warnings: [...warnings]
      }
      return out
    }

    const out: ExecuteBatchProgramOutcome = {
      ok: true,
      text: formatBatchSuccessText(res.success, logs),
      value: res.success,
      toolCallsCount: admittedCalls.length,
      toolsInvoked: [...admittedCalls],
      checkpoints: [...checkpoints],
      warnings: [...warnings]
    }
    return out
  })

export interface BuildExecuteBatchToolDeps {
  readonly listRegisteredTools: () => Effect.Effect<
    ReadonlyArray<Tool.Info & { readonly id: string }>
  >
  readonly dynamicRegistry: DynamicToolRegistryLike
  readonly suppressOpenCodeSessionSearch: boolean
  readonly isPsionicSession: (sessionID: string) => boolean
  readonly diagnostics: OaHarnessDiagnostics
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
  input: Schema.Struct({
    code: Schema.String.annotate({
      description:
        "Plain JavaScript batch program (no markdown fences) calling `await tools.<namespace>.<tool>(args)` and returning a compact summary."
    }),
    timeoutMs: Schema.optional(Schema.Number).annotate({
      description:
        "Optional wall-clock timeout in milliseconds (clamped to [50, 120000], default 60000)."
    })
  }),
  execute: (rawInput: unknown, toolCtx) =>
    Effect.gen(function* () {
      const sid = String(toolCtx.sessionID)
      if (deps.isPsionicSession(sid)) {
        return yield* new Tool.Error({
          message:
            "Refused: `openagents.execute_batch` is strictly disabled on <= 32K local Psionic profiles."
        })
      }
      const inpRec =
        typeof rawInput === "object" && rawInput !== null && !Array.isArray(rawInput)
          ? (rawInput as Record<string, unknown>)
          : {}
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

      const outcome = yield* executeBatchProgram({
        code: validated.code,
        timeoutMs,
        maxToolCalls: EXECUTE_BATCH_MAX_TOOL_CALLS,
        tools: specs
      })

      if (!outcome.ok) {
        return yield* new Tool.Error({ message: outcome.text })
      }

      return {
        content: [{ type: "text" as const, text: outcome.text }],
        metadata: {
          batchToolCalls: outcome.toolCallsCount,
          toolsInvoked: outcome.toolsInvoked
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

export function isCodeModeEnvEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  const raw = (env["OA_ENABLE_CODE_MODE"] ?? "").trim().toLowerCase()
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on"
}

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
  readonly maxToolCalls?: number | undefined
  readonly sessionStore?: BatchSessionStore | undefined
  readonly preflightValidator?: BatchPreflightValidator | undefined
}

export function splitMcpNamespace(toolName: string): {
  readonly namespace?: string | undefined
  readonly name: string
} {
  if (toolName.startsWith("mcp__")) {
    const rest = toolName.slice(5)
    const sep = rest.indexOf("__")
    if (sep > 0) {
      return {
        namespace: rest.slice(0, sep),
        name: rest.slice(sep + 2)
      }
    }
  }
  return { name: toolName }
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

      const decoded = Schema.decodeOption(ExecuteBatchArgsJson)(rawArgs.trim() || "{}")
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

      const specs: Array<BatchProgramToolSpec> = []
      for (const tool of availableTools) {
        if (!tool.isEnabled() || BATCH_DISALLOWED_TOOL_NAMES.has(tool.name)) continue
        const target = splitMcpNamespace(tool.name)
        if (BATCH_DISALLOWED_TOOL_NAMES.has(target.name)) continue
        specs.push({
          name: target.name,
          ...(target.namespace ? { namespace: target.namespace } : {}),
          description: tool.description,
          inputSchema: tool.parameters as unknown as Record<string, unknown>,
          readOnly: tool.isReadOnly(),
          execute: (args) => {
            const innerRawArgs =
              typeof args === "string"
                ? args
                : JSON.stringify(args && typeof args === "object" ? args : {})
            return invokeInnerTool({ tool, rawArgs: innerRawArgs, context }).pipe(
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
        })
      }

      const outcome = yield* executeBatchProgram({
        code: validated.code,
        background: input.background,
        timeoutMs,
        maxToolCalls,
        sessionStore,
        ...(options.preflightValidator ? { preflightValidator: options.preflightValidator } : {}),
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
      const decoded = Schema.decodeOption(ExecuteBatchArgsJson)(raw.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const firstLine = decoded.value.code.trim().split("\n")[0] ?? ""
      return firstLine.slice(0, 60)
    },
    executeRaw: (rawArgs, context) =>
      executeWithGate(rawArgs, context, options.defaultInvokeInnerTool),
    executeWithGate
  }
}
