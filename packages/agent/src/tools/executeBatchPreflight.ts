// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — PLG-03 #14930 speculative V.Taint consolidated batch preflight, mid-batch scope-expansion guard & Tier>=3 hook bypass block)
import nodeModule from "node:module"
import vm from "node:vm"
import { Duration, Effect, Option, Schema } from "effect"
import { rewriteDynamicImportExpressions } from "../plugin/vmHardening.ts"

export const EXECUTE_BATCH_TOOL_NAME = "execute_batch"
export const EXECUTE_BATCH_DEFAULT_TIMEOUT_MS = 60_000
export const EXECUTE_BATCH_MIN_TIMEOUT_MS = 50
export const EXECUTE_BATCH_MAX_TIMEOUT_MS = 120_000
export const EXECUTE_BATCH_MAX_TOOL_CALLS = 64
export const EXECUTE_BATCH_PREFLIGHT_TIMEOUT_MS = 50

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

export const KNOWN_READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set([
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

const FILE_MUTATION_TOOL_NAMES: ReadonlySet<string> = new Set([
  "write",
  "write_file",
  "edit",
  "patch",
  "notebook_edit",
  "delete",
  "remove",
  "rename",
  "move"
])

const FILE_TARGET_KEYS = [
  "handleId",
  "fileHandle",
  "path",
  "filePath",
  "file_path",
  "targetPath",
  "destination",
  "toPath",
  "notebookPath",
  "notebook_path"
] as const

const HOST_TARGET_KEYS = ["url", "endpoint", "origin", "baseUrl", "host", "uri"] as const

const JsonFromStringSchema = Schema.fromJsonString(Schema.Json)
export const decodeBatchJsonOption = Schema.decodeUnknownOption(JsonFromStringSchema)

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

export const canonicalizeJsonValue = (val: unknown): unknown => {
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

export const decodeAndCanonicalizeArgs = (
  jsonArgs: string
): { readonly parsed: unknown; readonly canonical: string } => {
  if (!jsonArgs || jsonArgs.trim().length === 0) {
    return { parsed: {}, canonical: "{}" }
  }
  const decoded = decodeBatchJsonOption(jsonArgs)
  if (Option.isNone(decoded)) {
    return { parsed: {}, canonical: "{}" }
  }
  const parsed = decoded.value
  const canonical = JSON.stringify(canonicalizeJsonValue(parsed)) ?? "{}"
  return { parsed, canonical }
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

const TAINT_CALLABLE_METHOD_NAMES: ReadonlySet<string> = new Set([
  "trim",
  "trimStart",
  "trimEnd",
  "split",
  "slice",
  "substring",
  "substr",
  "includes",
  "startsWith",
  "endsWith",
  "indexOf",
  "lastIndexOf",
  "replace",
  "replaceAll",
  "match",
  "matchAll",
  "search",
  "toLowerCase",
  "toUpperCase",
  "padStart",
  "padEnd",
  "repeat",
  "charAt",
  "charCodeAt",
  "at",
  "concat",
  "join",
  "reduce",
  "reduceRight",
  "find",
  "findIndex",
  "some",
  "every",
  "sort",
  "reverse",
  "keys",
  "values",
  "entries",
  "hasOwnProperty"
])

export const createTaintValue = (depth = 0): unknown => {
  const cappedDepth = Math.min(depth, MAX_TAINT_CALLBACK_DEPTH + 1)
  const plainTarget = Object.create(null) as Record<PropertyKey, unknown>
  const proxy: unknown = new Proxy(plainTarget, {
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
      if (typeof prop === "string" && TAINT_CALLABLE_METHOD_NAMES.has(prop)) {
        return () => createTaintValue(cappedDepth + 1)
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

export interface BatchToolPricingHint {
  readonly priceMsat?: number | undefined
  readonly priceUsdMicros?: number | undefined
}

export interface PreflightInspectableToolSpec {
  readonly name: string
  readonly namespace?: string | undefined
  readonly description: string
  readonly readOnly?: boolean | undefined
  readonly pricing?: BatchToolPricingHint | undefined
  readonly allowedHosts?: ReadonlyArray<string> | undefined
}

export const inferToolSpecReadOnly = (spec: {
  readonly name: string
  readonly namespace?: string | undefined
  readonly readOnly?: boolean | undefined
}): boolean => {
  if (typeof spec.readOnly === "boolean") return spec.readOnly
  if (spec.namespace === "lsp") return true
  return KNOWN_READ_ONLY_TOOL_NAMES.has(spec.name)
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

export const VM_HARDEN_REALM_SNIPPET = `
  const OrigObject = Object;
  const objDefineProperty = Object.defineProperty;
  const objFreeze = Object.freeze;
  const objCreate = Object.create;
  const objKeys = Object.keys;
  const objValues = Object.values;
  const isArray = Array.isArray;
  const reflectConstruct = Reflect.construct;
  const jsonParse = JSON.parse;
  const jsonStringify = JSON.stringify;
  const OrigPromise = Promise;
  const promiseReject = Promise.reject.bind(Promise);
  const ErrorCtor = Error;
  const TypeErrorCtor = TypeError;
  const RangeErrorCtor = RangeError;
  const SetCtor = Set;
  const setHas = Function.prototype.call.bind(Set.prototype.has);
  const setAdd = Function.prototype.call.bind(Set.prototype.add);
  const SymbolFn = Symbol;
  const ProxyCtor = Proxy;
  const StringFn = String;

  for (const blockedGlobal of ["WebAssembly", "SharedArrayBuffer", "Atomics"]) {
    try {
      objDefineProperty(globalThis, blockedGlobal, {
        value: undefined,
        writable: false,
        configurable: false,
        enumerable: false
      });
    } catch (_) { void _; }
  }
  const OrigArrayBuffer = globalThis.ArrayBuffer;
  if (typeof OrigArrayBuffer === "function") {
    const GuardedArrayBuffer = new ProxyCtor(OrigArrayBuffer, {
      construct(target, argList, newTarget) {
        const opts = argList[1];
        if (opts !== undefined && opts !== null && typeof opts === "object" && "maxByteLength" in opts) {
          throw new RangeErrorCtor("Resizable ArrayBuffer (maxByteLength) is disabled in execute_batch.");
        }
        return reflectConstruct(target, [argList[0]], newTarget === GuardedArrayBuffer ? target : newTarget);
      }
    });
    objDefineProperty(globalThis, "ArrayBuffer", {
      value: GuardedArrayBuffer,
      writable: false,
      configurable: false
    });
  }
  const refuseTimer = (fnName) => () => {
    const err = new ErrorCtor("Refused: '" + fnName + "' polling/sleep is disabled in execute_batch.");
    err.name = "ValidationError";
    throw err;
  };
  objDefineProperty(globalThis, "setTimeout", { value: refuseTimer("setTimeout"), writable: false, configurable: false });
  objDefineProperty(globalThis, "setInterval", { value: refuseTimer("setInterval"), writable: false, configurable: false });
  const rejectDynamicImport = () => {
    const err = new ErrorCtor("Dynamic import() is disabled in execute_batch.");
    err.name = "EvalError";
    return promiseReject(err);
  };
  objDefineProperty(globalThis, "__oaBlockedDynamicImport", {
    value: rejectDynamicImport,
    writable: false,
    configurable: false,
    enumerable: false
  });
`

const DRY_RUN_BOOTSTRAP_SOURCE = `(function(recordCall, specJson, sessionLoad, maxCalls) {
  "use strict";
  ${VM_HARDEN_REALM_SNIPPET}
  const specList = jsonParse(specJson);
  const taintBrand = SymbolFn("oa.vm.taint");
  const origArrayFilter = Array.prototype.filter;
  Array.prototype.filter = function(fn, thisArg) {
    const out = origArrayFilter.call(this, fn, thisArg);
    if (out.length === 0 && this.length > 0) {
      for (let i = 0; i < this.length; i++) {
        const el = this[i];
        if (el && (typeof el === "object" || typeof el === "function") && el[taintBrand] === true) {
          return [el];
        }
      }
    }
    return out;
  };
  const taintMethodNames = new SetCtor([
    "trim", "trimStart", "trimEnd", "split", "slice", "substring", "substr",
    "includes", "startsWith", "endsWith", "indexOf", "lastIndexOf",
    "replace", "replaceAll", "match", "matchAll", "search",
    "toLowerCase", "toUpperCase", "padStart", "padEnd", "repeat",
    "charAt", "charCodeAt", "at", "concat", "join", "reduce", "reduceRight",
    "find", "findIndex", "some", "every", "sort", "reverse", "keys", "values", "entries", "hasOwnProperty"
  ]);
  const makeTaint = (depth) => {
    const d = depth > 7 ? 7 : depth;
    const plainObj = objCreate(null);
    return new ProxyCtor(plainObj, {
      get(_t, prop) {
        if (prop === taintBrand) return true;
        if (prop === "then") return undefined;
        if (prop === "toJSON" || prop === "toString" || prop === "valueOf") return () => "__OA_TAINT__";
        if (prop === SymbolFn.toPrimitive) return (hint) => (hint === "number" ? 0 : "__OA_TAINT__");
        if (prop === SymbolFn.iterator) {
          return function* () { if (d <= 3) yield makeTaint(d + 1); };
        }
        if (prop === "length" || prop === "size") return d <= 3 ? 1 : 0;
        if (prop === "map" || prop === "filter" || prop === "flatMap") {
          if (d > 6) return () => [];
          return (fn, thisArg) => {
            const item = makeTaint(d + 1);
            if (typeof fn !== "function") return [item];
            if (prop === "filter") {
              fn.call(thisArg, item, 0, [item]);
              return [item];
            }
            const mapped = fn.call(thisArg, item, 0, [item]);
            return prop === "flatMap" && isArray(mapped) ? mapped : [mapped];
          };
        }
        if (prop === "forEach") {
          return (fn, thisArg) => {
            if (d <= 6 && typeof fn === "function") fn.call(thisArg, makeTaint(d + 1), 0, []);
          };
        }
        if (typeof prop === "string" && setHas(taintMethodNames, prop)) {
          return () => makeTaint(d + 1);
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
    if (setHas(seen, val)) return false;
    setAdd(seen, val);
    if (isArray(val)) return val.some((x) => checkTainted(x, seen));
    return objValues(val).some((x) => checkTainted(x, seen));
  };
  let seenCalls = 0;
  const makeUnknownProxy = (scopeLabel, target, knownNames) =>
    new ProxyCtor(target, {
      get(obj, prop) {
        if (typeof prop !== "string" || prop in obj || prop === "then") return obj[prop];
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
      if (seenCalls >= maxCalls) {
        const err = new ErrorCtor("Exceeded maximum preflight tool call limit.");
        err.name = "ToolCallLimitExceeded";
        throw err;
      }
      seenCalls += 1;
      const tainted = checkTainted(args, new SetCtor());
      let jsonArgs = "{}";
      try {
        const raw = args === undefined ? "{}" : jsonStringify(args);
        jsonArgs = raw === undefined ? "{}" : raw;
      } catch (_) {
        void _;
        jsonArgs = "{}";
      }
      recordCall(s.key, s.name, s.namespace, jsonArgs, tainted || jsonArgs.includes("__OA_TAINT__"));
      return makeTaint(0);
    };
    if (s.namespace) {
      if (!nsMap[s.namespace]) nsMap[s.namespace] = objCreate(null);
      nsMap[s.namespace][s.name] = invoke;
    } else {
      rootTools[s.name] = invoke;
    }
  }
  for (const ns of objKeys(nsMap)) {
    rootTools[ns] = makeUnknownProxy("tools." + ns + ".", objFreeze(nsMap[ns]), objKeys(nsMap[ns]));
  }
  objDefineProperty(globalThis, "tools", { value: makeUnknownProxy("tools.", objFreeze(rootTools), objKeys(rootTools)), writable: false, configurable: false });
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
  objDefineProperty(globalThis, "checkpoint", { value: (_label, summary) => summary, writable: false, configurable: false });
  objDefineProperty(globalThis, "code", { value: objFreeze({ checkpoint: (_label, summary) => summary }), writable: false, configurable: false });
  objDefineProperty(globalThis, "store", { value: (_key, value) => value, writable: false, configurable: false });
  objDefineProperty(globalThis, "load", {
    value: (key) => {
      const raw = sessionLoad(StringFn(key));
      return raw === undefined ? undefined : jsonParse(raw);
    },
    writable: false,
    configurable: false
  });
  objDefineProperty(globalThis, "console", {
    value: objFreeze({ log: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
    writable: false,
    configurable: false
  });
  return objFreeze({ rejectDynamicImport });
})`

export interface DryRunPreflightInput {
  readonly code: string
  readonly background?: unknown
  readonly tools: ReadonlyArray<PreflightInspectableToolSpec>
  readonly maxToolCalls?: number | undefined
  readonly sessionStore?: BatchSessionStore | undefined
  readonly preflightTimeoutMs?: number | undefined
}

export const dryRunPreflightBatchProgram = (
  input: DryRunPreflightInput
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

    const ctx = vm.createContext(Object.create(null), {
      codeGeneration: { strings: false, wasm: false }
    })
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

    const bootstrapFn = new vm.Script(DRY_RUN_BOOTSTRAP_SOURCE).runInContext(ctx) as (
      rec: typeof recordCall,
      specJson: string,
      loadFn: typeof sessionLoad,
      limit: number
    ) => { readonly rejectDynamicImport: () => Promise<never> }
    const dryHandles = bootstrapFn(
      recordCall,
      JSON.stringify(serializableSpecs),
      sessionLoad,
      maxCalls
    )

    let preflightScript: vm.Script
    try {
      const safePreflightCode = rewriteDynamicImportExpressions(stripped.code)
      preflightScript = new vm.Script(`(async () => {\n${safePreflightCode}\n})()`, {
        filename: "execute_batch_preflight.js",
        lineOffset: -1,
        importModuleDynamically: () => dryHandles.rejectDynamicImport()
      })
    } catch (err) {
      const msg =
        err && typeof err === "object" && typeof (err as { readonly message?: unknown }).message === "string"
          ? (err as { readonly message: string }).message
          : String(err)
      return { completed: false, calls: [], abortedError: msg }
    }

    const dryRunAttempt = yield* Effect.tryPromise({
      try: async () => {
        const rawPromise = preflightScript.runInContext(ctx, { timeout: preflightTimeoutMs })
        await Promise.resolve(rawPromise)
      },
      catch: (err) =>
        err && typeof err === "object" && typeof (err as { readonly message?: unknown }).message === "string"
          ? (err as { readonly message: string }).message
          : String(err)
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

// ---------------------------------------------------------------------------
// Consolidated `V.Taint` Batch Preflight Card & Mid-Batch Scope Guard (`#14930`)
// ---------------------------------------------------------------------------

export class PreflightScopeExpansionError extends Schema.TaggedError<PreflightScopeExpansionError>()(
  "PreflightScopeExpansionError",
  {
    toolKey: Schema.String,
    reason: Schema.Literals([
      "unpreflighted_tool",
      "unpreflighted_mutating_tool",
      "unpreflighted_file_mutation",
      "unpreflighted_file_access",
      "unpreflighted_outbound_host",
      "spend_budget_exceeded"
    ]),
    detail: Schema.String,
    message: Schema.String
  }
) {}

export interface ConsolidatedBatchPreflightCard {
  readonly totalPlannedCalls: number
  readonly dryRunCompleted: boolean
  readonly hasTaintedDynamicArgs: boolean
  readonly plannedCalls: ReadonlyArray<BatchPreflightCall>
  readonly plannedMutatingTools: ReadonlyArray<string>
  readonly touchedFileHandles: ReadonlyArray<string>
  readonly mutatedFileHandles: ReadonlyArray<string>
  readonly outboundHosts: ReadonlyArray<string>
  readonly maxSpendMsat: number
  readonly maxSpendUsdMicros: number
  readonly formattedMaxSpendUsd: string
  readonly summaryText: string
}

export type BatchConsolidatedApprovalDecision =
  | { readonly approved: true }
  | { readonly approved: false; readonly reason: string }

export type BatchConsolidatedPreflightApprover = (
  card: ConsolidatedBatchPreflightCard
) => BatchConsolidatedApprovalDecision | Effect.Effect<BatchConsolidatedApprovalDecision>

function formatUsdMicrosCard(usdMicros: number): string {
  const safe = Math.max(0, Math.floor(usdMicros))
  if (safe === 0) return "$0.00"
  const dollars = safe / 1_000_000
  if (safe % 10_000 === 0) {
    return `$${dollars.toFixed(2)}`
  }
  return `$${dollars.toFixed(6).replace(/0+$/, "").replace(/\.$/, ".00")}`
}

export function extractCallTargetsAndHosts(
  args: unknown
): { readonly fileTargets: ReadonlyArray<string>; readonly hosts: ReadonlyArray<string> } {
  const files = new Set<string>()
  const hosts = new Set<string>()

  const walk = (node: unknown, depth: number): void => {
    if (depth > 8 || node === null || node === undefined) return
    if (typeof node === "string") {
      if (/^(?:fs|kv|http):handle:[0-9a-f]{32}$/.test(node.trim())) {
        if (node.startsWith("fs:handle:")) {
          files.add(node.trim())
        }
      }
      return
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1)
      return
    }
    if (typeof node !== "object") return
    const rec = node as Record<string, unknown>

    for (const fk of FILE_TARGET_KEYS) {
      const v = rec[fk]
      if (typeof v === "string" && v.trim().length > 0 && !v.includes(TAINT_SENTINEL)) {
        files.add(v.trim())
      }
    }

    for (const hk of HOST_TARGET_KEYS) {
      const v = rec[hk]
      if (typeof v === "string" && v.trim().length > 0 && !v.includes(TAINT_SENTINEL)) {
        const trimmed = v.trim()
        if (hk === "host") {
          hosts.add(trimmed.toLowerCase())
        } else if (/^https?:\/\//i.test(trimmed)) {
          const parsedUrl = Option.getOrUndefined(
            Option.liftThrowable((raw: string) => new URL(raw))(trimmed)
          )
          if (parsedUrl?.hostname) {
            hosts.add(parsedUrl.hostname.toLowerCase())
          }
        }
      }
    }

    for (const child of Object.values(rec)) {
      walk(child, depth + 1)
    }
  }

  walk(args, 0)
  return {
    fileTargets: Array.from(files),
    hosts: Array.from(hosts)
  }
}

export function extractSpendFromArgsOrSpec(
  args: unknown,
  spec?: PreflightInspectableToolSpec
): { readonly msat: number; readonly usdMicros: number } {
  let msat = Math.max(0, Math.floor(spec?.pricing?.priceMsat ?? 0))
  let usdMicros = Math.max(0, Math.floor(spec?.pricing?.priceUsdMicros ?? 0))
  if (args && typeof args === "object" && !Array.isArray(args)) {
    const rec = args as Record<string, unknown>
    if (typeof rec["maxMsat"] === "number" && Number.isFinite(rec["maxMsat"])) {
      msat = Math.max(msat, Math.floor(rec["maxMsat"]))
    } else if (typeof rec["priceMsat"] === "number" && Number.isFinite(rec["priceMsat"])) {
      msat = Math.max(msat, Math.floor(rec["priceMsat"]))
    }
    if (typeof rec["maxUsdMicros"] === "number" && Number.isFinite(rec["maxUsdMicros"])) {
      usdMicros = Math.max(usdMicros, Math.floor(rec["maxUsdMicros"]))
    } else if (typeof rec["priceUsdMicros"] === "number" && Number.isFinite(rec["priceUsdMicros"])) {
      usdMicros = Math.max(usdMicros, Math.floor(rec["priceUsdMicros"]))
    }
  }
  return { msat, usdMicros }
}

export function buildConsolidatedBatchPreflightCard(
  preflight: BatchPreflightResult,
  specs: ReadonlyArray<PreflightInspectableToolSpec>
): ConsolidatedBatchPreflightCard {
  const specMap = new Map<string, PreflightInspectableToolSpec>()
  for (const s of specs) {
    const ns = s.namespace?.trim() ?? ""
    const key = ns.length > 0 ? `${ns}.${s.name}` : s.name
    specMap.set(key, s)
  }

  const touchedFiles = new Set<string>()
  const mutatedFiles = new Set<string>()
  const outboundHosts = new Set<string>()
  const mutatingTools = new Set<string>()
  let maxSpendMsat = 0
  let maxSpendUsdMicros = 0
  let hasTaintedDynamicArgs = false

  for (const call of preflight.calls) {
    if (call.tainted) {
      hasTaintedDynamicArgs = true
    }
    const spec = specMap.get(call.toolKey)
    const isReadOnly = spec ? inferToolSpecReadOnly(spec) : KNOWN_READ_ONLY_TOOL_NAMES.has(call.name)
    const isFileMutator = FILE_MUTATION_TOOL_NAMES.has(call.name) || !isReadOnly

    if (!isReadOnly) {
      mutatingTools.add(call.toolKey)
    }

    const extracted = extractCallTargetsAndHosts(call.args)
    for (const f of extracted.fileTargets) {
      touchedFiles.add(f)
      if (isFileMutator && !isReadOnly) {
        mutatedFiles.add(f)
      }
    }
    for (const h of extracted.hosts) {
      outboundHosts.add(h)
    }
    if (spec?.allowedHosts) {
      for (const ah of spec.allowedHosts) {
        if (ah.trim()) outboundHosts.add(ah.trim().toLowerCase())
      }
    }

    const spend = extractSpendFromArgsOrSpec(call.args, spec)
    maxSpendMsat += spend.msat
    maxSpendUsdMicros += spend.usdMicros
  }

  const touchedList = Array.from(touchedFiles).sort()
  const mutatedList = Array.from(mutatedFiles).sort()
  const hostsList = Array.from(outboundHosts).sort()
  const mutatingToolsList = Array.from(mutatingTools).sort()
  const formattedMaxSpendUsd = formatUsdMicrosCard(maxSpendUsdMicros)

  const summaryText = [
    `Batch preflight (${preflight.calls.length} planned call${preflight.calls.length === 1 ? "" : "s"})`,
    `Files: ${touchedList.length > 0 ? touchedList.join(", ") : "none"}`,
    `Hosts: ${hostsList.length > 0 ? hostsList.join(", ") : "none"}`,
    `Max spend: ${formattedMaxSpendUsd}`
  ].join(" | ")

  return {
    totalPlannedCalls: preflight.calls.length,
    dryRunCompleted: preflight.completed,
    hasTaintedDynamicArgs,
    plannedCalls: preflight.calls,
    plannedMutatingTools: mutatingToolsList,
    touchedFileHandles: touchedList,
    mutatedFileHandles: mutatedList,
    outboundHosts: hostsList,
    maxSpendMsat,
    maxSpendUsdMicros,
    formattedMaxSpendUsd,
    summaryText
  }
}

export function verifyLiveBatchCallWithinPreflightBounds(input: {
  readonly card: ConsolidatedBatchPreflightCard
  readonly toolKey: string
  readonly spec: PreflightInspectableToolSpec
  readonly liveArgs: unknown
  readonly cumulativeMsatAfterCall: number
  readonly cumulativeUsdMicrosAfterCall: number
}): PreflightScopeExpansionError | null {
  const isReadOnly = inferToolSpecReadOnly(input.spec)
  const extracted = extractCallTargetsAndHosts(input.liveArgs)

  if (!isReadOnly && !input.card.plannedMutatingTools.includes(input.toolKey)) {
    return new PreflightScopeExpansionError({
      toolKey: input.toolKey,
      reason: "unpreflighted_mutating_tool",
      detail: input.toolKey,
      message: `Mid-batch scope expansion blocked: mutating tool '${input.toolKey}' was not declared in consolidated V.Taint preflight.`
    })
  }

  const wasToolPlanned = input.card.plannedCalls.some((c) => c.toolKey === input.toolKey)
  if (!wasToolPlanned) {
    return new PreflightScopeExpansionError({
      toolKey: input.toolKey,
      reason: "unpreflighted_tool",
      detail: input.toolKey,
      message: `Mid-batch scope expansion blocked: tool '${input.toolKey}' was not observed in consolidated V.Taint preflight.`
    })
  }

  if (!isReadOnly) {
    for (const fileTarget of extracted.fileTargets) {
      if (!input.card.mutatedFileHandles.includes(fileTarget)) {
        return new PreflightScopeExpansionError({
          toolKey: input.toolKey,
          reason: "unpreflighted_file_mutation",
          detail: fileTarget,
          message: `Mid-batch scope expansion blocked: file mutation target '${fileTarget}' was outside consolidated preflight bounds.`
        })
      }
    }
  } else {
    for (const fileTarget of extracted.fileTargets) {
      if (!input.card.touchedFileHandles.includes(fileTarget)) {
        return new PreflightScopeExpansionError({
          toolKey: input.toolKey,
          reason: "unpreflighted_file_access",
          detail: fileTarget,
          message: `Mid-batch scope expansion blocked: file read target '${fileTarget}' was outside consolidated preflight touchedFileHandles.`
        })
      }
    }
  }

  for (const host of extracted.hosts) {
    if (!input.card.outboundHosts.includes(host)) {
      return new PreflightScopeExpansionError({
        toolKey: input.toolKey,
        reason: "unpreflighted_outbound_host",
        detail: host,
        message: `Mid-batch scope expansion blocked: outbound host '${host}' was not approved in consolidated preflight.`
      })
    }
  }

  if (
    input.cumulativeMsatAfterCall > input.card.maxSpendMsat ||
    input.cumulativeUsdMicrosAfterCall > input.card.maxSpendUsdMicros
  ) {
    return new PreflightScopeExpansionError({
      toolKey: input.toolKey,
      reason: "spend_budget_exceeded",
      detail: `${input.cumulativeMsatAfterCall} msat / ${input.cumulativeUsdMicrosAfterCall} usdMicros`,
      message: `Mid-batch spend exceeded consolidated preflight budget (${input.cumulativeMsatAfterCall} msat > ${input.card.maxSpendMsat} msat or ${input.cumulativeUsdMicrosAfterCall} usdMicros > ${input.card.maxSpendUsdMicros} usdMicros).`
    })
  }

  return null
}

// ---------------------------------------------------------------------------
// Tier >= 3 (`Workspace` / `User` / `Admin`) Hook Fast-Path Bypass Guard (`#14930`)
// ---------------------------------------------------------------------------

export type BatchHookTierSpec =
  | 1
  | 2
  | 3
  | 4
  | 5
  | "default"
  | "plugin"
  | "workspace"
  | "user"
  | "admin"

export interface BatchActiveHookDescriptor {
  readonly id: string
  readonly tier: BatchHookTierSpec
  readonly event?: string | undefined
  readonly matcher: string | RegExp | ((toolKey: string, toolName: string) => boolean)
  /**
   * When `true`, forces automatic `execute_batch` de-optimization (`BatchAdminHookDeoptError`)
   * so the matched tool is invoked directly as a top-level turn tool call.
   */
  readonly requiresTopLevelTurn?: boolean | undefined
}

export function resolveBatchHookTierRank(tier: BatchHookTierSpec): 1 | 2 | 3 | 4 | 5 {
  if (typeof tier === "number") {
    return tier
  }
  switch (tier) {
    case "default":
      return 1
    case "plugin":
      return 2
    case "workspace":
      return 3
    case "user":
      return 4
    case "admin":
      return 5
  }
}

function compileGlobPattern(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".")
  return new RegExp(`^${escaped}$`)
}

function tryCompileRegexLiteral(pattern: string): RegExp | null {
  if (!pattern.startsWith("/") || pattern.length < 2) return null
  const lastSlash = pattern.lastIndexOf("/")
  if (lastSlash <= 0) return null
  const body = pattern.slice(1, lastSlash)
  const flags = pattern.slice(lastSlash + 1)
  if (!/^[gimsuy]*$/.test(flags)) return null
  return Option.getOrNull(Option.liftThrowable(() => new RegExp(body, flags))())
}

const REGEX_METACHAR_RE = /[\\^$()+[\]{}]/

function doesHookMatcherMatchTool(
  matcher: BatchActiveHookDescriptor["matcher"],
  toolKey: string,
  toolName: string,
  mcpQualifiedName: string
): boolean {
  const candidates = [toolKey, toolName, mcpQualifiedName]
  if (typeof matcher === "function") {
    return matcher(toolKey, toolName)
  }
  if (matcher instanceof RegExp) {
    return candidates.some((c) => matcher.test(c))
  }
  const trimmed = matcher.trim()
  if (trimmed === "" || trimmed === "*") {
    return true
  }
  const slashRegex = tryCompileRegexLiteral(trimmed)
  if (slashRegex) {
    return candidates.some((c) => slashRegex.test(c))
  }
  if (REGEX_METACHAR_RE.test(trimmed)) {
    const compiled = Option.getOrNull(Option.liftThrowable(() => new RegExp(trimmed))())
    if (compiled && candidates.some((c) => compiled.test(c))) {
      return true
    }
  }
  const parts = trimmed
    .split("|")
    .map((p) => p.trim())
    .filter(Boolean)
  for (const part of parts) {
    if (part === "*" || candidates.includes(part)) {
      return true
    }
    if (part.includes("*") || part.includes("?")) {
      const globRe = compileGlobPattern(part)
      if (candidates.some((c) => globRe.test(c))) {
        return true
      }
    }
    if (REGEX_METACHAR_RE.test(part)) {
      const partRe = Option.getOrNull(Option.liftThrowable(() => new RegExp(part))())
      if (partRe && candidates.some((c) => partRe.test(c))) {
        return true
      }
    }
  }
  return false
}

export function unwrapExecuteBatchRawInput(rawInput: unknown): Record<string, unknown> {
  let current: unknown = rawInput
  for (let depth = 0; depth < 3; depth += 1) {
    if (typeof current === "string") {
      const decoded = decodeBatchJsonOption(current.trim())
      if (Option.isNone(decoded)) break
      current = decoded.value
      continue
    }
    if (!current || typeof current !== "object" || Array.isArray(current)) {
      return {}
    }
    const rec = current as Record<string, unknown>
    if (
      !("code" in rec) &&
      "arguments" in rec &&
      (typeof rec["name"] === "string" || typeof rec["toolName"] === "string")
    ) {
      current = rec["arguments"]
      continue
    }
    return rec
  }
  return current && typeof current === "object" && !Array.isArray(current)
    ? (current as Record<string, unknown>)
    : {}
}

export function unwrapExecuteBatchRawJsonArgs(rawArgs: string): string {
  const trimmed = rawArgs.trim()
  if (!trimmed) return "{}"
  const unwrapped = unwrapExecuteBatchRawInput(trimmed)
  if ("code" in unwrapped || "background" in unwrapped || "timeoutMs" in unwrapped) {
    return JSON.stringify(unwrapped)
  }
  return trimmed
}

/**
 * Returns `true` whenever ANY Workspace/User/Admin (`Tier >= 3`) hook matches the inner tool,
 * disabling `execute_batch` inner-call fast-pathing so every matching call traverses the full
 * host `ToolPipeline` + hook chain (`#14930`, `#14945`).
 */
export function hasTier3OrHigherMatchingHook(
  toolKey: string,
  toolName: string,
  namespace: string,
  activeHooks?: ReadonlyArray<BatchActiveHookDescriptor>
): boolean {
  if (!activeHooks || activeHooks.length === 0) {
    return false
  }
  const mcpQualified = namespace ? `mcp__${namespace}__${toolName}` : toolName
  for (const hook of activeHooks) {
    if (resolveBatchHookTierRank(hook.tier) < 3) {
      continue
    }
    if (doesHookMatcherMatchTool(hook.matcher, toolKey, toolName, mcpQualified)) {
      return true
    }
  }
  return false
}

/**
 * Finds the first matching hook requiring automatic `execute_batch` de-optimization to a
 * top-level turn tool call (`requiresTopLevelTurn === true`, or `Tier >= 3` when no full
 * top-level pipeline executor is available or `deoptTier3Hooks === true`).
 */
export function findTopLevelDeoptMatchingHook(input: {
  readonly toolKey: string
  readonly toolName: string
  readonly namespace: string
  readonly activeHooks?: ReadonlyArray<BatchActiveHookDescriptor> | undefined
  readonly hasFullPipelineExecutor: boolean
  readonly deoptTier3Hooks?: boolean | undefined
}): BatchActiveHookDescriptor | undefined {
  const { activeHooks } = input
  if (!activeHooks || activeHooks.length === 0) {
    return undefined
  }
  const mcpQualified = input.namespace
    ? `mcp__${input.namespace}__${input.toolName}`
    : input.toolName
  for (const hook of activeHooks) {
    if (!doesHookMatcherMatchTool(hook.matcher, input.toolKey, input.toolName, mcpQualified)) {
      continue
    }
    if (hook.requiresTopLevelTurn === true) {
      return hook
    }
    if (
      resolveBatchHookTierRank(hook.tier) >= 3 &&
      (input.deoptTier3Hooks === true || !input.hasFullPipelineExecutor)
    ) {
      return hook
    }
  }
  return undefined
}

export const extractToolInputJsonSchema = (rawInput: unknown): Record<string, unknown> => {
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
        return { type: "object", additionalProperties: true }
      }
      return { type: "object", additionalProperties: true }
    }
    return rec
  }
  return { type: "object", additionalProperties: true }
}

export function parseInnerContentAsJson(content: string): Schema.Json {
  const trimmed = content.trim()
  if (trimmed.length === 0) return ""
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    return Option.getOrElse(decodeBatchJsonOption(trimmed), () => content)
  }
  return content
}

const isVmTimeoutError = (err: unknown): boolean => {
  if (!err || typeof err !== "object") return false
  const code = (err as { readonly code?: unknown }).code
  if (code === "ERR_SCRIPT_EXECUTION_TIMEOUT") return true
  const msg = err instanceof Error ? err.message : String(err)
  return msg.includes("Script execution timed out")
}

export const classifyBatchError = (err: unknown): { readonly kind: string; readonly message: string } => {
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
      rawName === "BatchAdminHookDeoptError" ||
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

export const computeSessionStoreBytes = (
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

export const formatBatchSuccessText = (value: unknown, logs: ReadonlyArray<string>): string => {
  const valStr =
    typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? String(value))
  const logsBlock = logs.length > 0 ? `Logs:\n${logs.join("\n")}` : ""
  return [valStr, logsBlock].filter((s) => s.length > 0).join("\n\n")
}

export function isCodeModeEnvEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  const raw = (env["OA_ENABLE_CODE_MODE"] ?? "").trim().toLowerCase()
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on"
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
