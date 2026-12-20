// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — PLG-03 #14930 isolated worker_threads entry for Tier-2 sandboxed-mod compartments, SAB 3-tier stamps & microtask stalled() deadlock detector)
import nodeModule from "node:module"
import { isMainThread, parentPort, workerData, type MessagePort } from "node:worker_threads"
import {
  SAB_SLOT_ACCUMULATED_GUEST_MS,
  SAB_SLOT_ENTER_MS_HIGH,
  SAB_SLOT_ENTER_MS_LOW,
  SAB_SLOT_EPOCH_STAMP,
  SAB_SLOT_HOOK_INDEX,
  SAB_SLOT_PLUGIN_INDEX,
  SAB_SLOT_STATE,
  SAB_STATE_AWAITING_HOST_IO,
  SAB_STATE_EXECUTING_GUEST,
  SAB_STATE_IDLE
} from "./sabHangWatchdog.ts"
import {
  buildVmCompartmentHardeningBootstrapSource,
  rewriteDynamicImportExpressions
} from "./vmHardening.ts"

export interface ModWorkerInitData {
  readonly __oaModWorkerAutoStart?: boolean | undefined
  readonly __oaInProcessPortMode?: boolean | undefined
  readonly sab: SharedArrayBuffer
  readonly maxProxyDepth?: number | undefined
  readonly maxBindDepth?: number | undefined
  readonly stackHeadroomFrames?: number | undefined
}

export interface ModWorkerRegisteredToolMeta {
  readonly name: string
  readonly description: string
  readonly hasCompensate: boolean
  readonly hookSlotIndex: number
}

export interface ModWorkerRegisteredHookMeta {
  readonly stage: "execute.before" | "execute.after"
  readonly hookSlotIndex: number
}

export interface ModWorkerStructuredErrorShape {
  readonly kind: string
  readonly code?: string | undefined
  readonly handleId?: string | undefined
  readonly handleKind?: "fs" | "kv" | "http" | undefined
  readonly reason?: string | undefined
  readonly capabilityKey?: string | undefined
  readonly mutatedFields?: ReadonlyArray<string> | undefined
  readonly drainedMacrotaskTicks?: number | undefined
  readonly pendingHostCalls?: number | undefined
  readonly message: string
}

export type ModWorkerHostToGuestMessage =
  | {
      readonly type: "load_plugin"
      readonly reqId: number
      readonly pluginId: string
      readonly pluginSlotIndex: number
      readonly hookSlotBase: number
      readonly code: string
      readonly initialState: unknown
      readonly availableTools: ReadonlyArray<{
        readonly key: string
        readonly namespace: string
        readonly name: string
        readonly description?: string | undefined
      }>
    }
  | {
      readonly type: "invoke_tool"
      readonly reqId: number
      readonly pluginId: string
      readonly pluginSlotIndex: number
      readonly hookSlotIndex: number
      readonly toolName: string
      readonly mode: "execute" | "compensate"
      readonly args: unknown
      readonly forwardResult?: unknown
      readonly compensateMeta?: { readonly stepIndex: number; readonly failureReason: string } | undefined
    }
  | {
      readonly type: "invoke_hook"
      readonly reqId: number
      readonly pluginId: string
      readonly pluginSlotIndex: number
      readonly hookSlotIndex: number
      readonly stage: "execute.before" | "execute.after"
      readonly postApprovalImmutable: boolean
      readonly event: {
        readonly tool: string
        readonly sessionID: string
        readonly callID: string
        readonly input: unknown
        readonly status?: "completed" | "error" | undefined
        readonly result?: unknown
        readonly error?: unknown
      }
    }
  | {
      readonly type: "eval_batch"
      readonly reqId: number
      readonly pluginId: string
      readonly pluginSlotIndex: number
      readonly hookSlotIndex: number
      readonly code: string
      readonly availableTools: ReadonlyArray<{
        readonly key: string
        readonly namespace: string
        readonly name: string
        readonly description?: string | undefined
      }>
      readonly initialStoreEntries?: ReadonlyArray<readonly [string, string]> | undefined
      readonly maxStoreBytes?: number | undefined
    }
  | {
      readonly type: "probe_env"
      readonly reqId: number
      readonly pluginId: string
      readonly pluginSlotIndex: number
      readonly hookSlotIndex: number
    }
  | {
      readonly type: "host_call_reply"
      readonly callId: number
      readonly ok: boolean
      readonly value?: unknown
      readonly error?: ModWorkerStructuredErrorShape | undefined
    }

export type ModWorkerGuestToHostMessage =
  | {
      readonly type: "ready"
      readonly envKeysCount: number
    }
  | {
      readonly type: "plugin_loaded"
      readonly reqId: number
      readonly ok: boolean
      readonly tools?: ReadonlyArray<ModWorkerRegisteredToolMeta> | undefined
      readonly hooks?: ReadonlyArray<ModWorkerRegisteredHookMeta> | undefined
      readonly committedState?: unknown
      readonly error?: ModWorkerStructuredErrorShape | undefined
    }
  | {
      readonly type: "invocation_result"
      readonly reqId: number
      readonly ok: boolean
      readonly value?: unknown
      readonly committedState?: unknown
      readonly logs?: ReadonlyArray<string> | undefined
      readonly checkpoints?: ReadonlyArray<{ readonly label: string; readonly summaryJson: string }> | undefined
      readonly storeEntries?: ReadonlyArray<readonly [string, string]> | undefined
      readonly error?: ModWorkerStructuredErrorShape | undefined
    }
  | {
      readonly type: "host_call"
      readonly callId: number
      readonly reqId: number
      readonly pluginId: string
      readonly callKind:
        | "tool"
        | "batch_checkpoint"
        | "handle_fs_read"
        | "handle_fs_write"
        | "handle_kv_get"
        | "handle_kv_set"
        | "handle_kv_del"
        | "handle_http"
      readonly target: string
      readonly payload: unknown
    }

export function buildModWorkerThreadEvalSource(options?: {
  readonly maxProxyDepth?: number | undefined
  readonly maxBindDepth?: number | undefined
  readonly stackHeadroomFrames?: number | undefined
}): string {
  const compartmentHardening = buildVmCompartmentHardeningBootstrapSource(options)

  return `"use strict";
(function() {
  const { parentPort, workerData } = require("node:worker_threads");
  const vm = require("node:vm");
  const utilTypes = require("node:util").types;
  const hostSetImmediate = setImmediate;
  const perf = performance;
  const BufferRef = Buffer;

  const inProcessMode = Boolean(workerData && workerData.__oaInProcessPortMode);
  const envKeysCount = Object.keys((typeof process === "object" && process && process.env) || {}).length;

  if (!inProcessMode) {
    const WORKER_STRIP = ["fetch", "WebSocket", "EventSource", "XMLHttpRequest"];
    for (let i = 0; i < WORKER_STRIP.length; i++) {
      try { delete globalThis[WORKER_STRIP[i]]; } catch (_) {}
      try { globalThis[WORKER_STRIP[i]] = undefined; } catch (_) {}
    }
    try { process.dlopen = undefined; } catch (_) {}
    try { process._linkedBinding = undefined; } catch (_) {}
    try { process.getBuiltinModule = undefined; } catch (_) {}
    try { process.mainModule = undefined; } catch (_) {}
    try { process.binding = function() { throw new Error("process.binding is disabled in modWorker"); }; } catch (_) {}
    try { delete globalThis.process; } catch (_) {}
  }

  const sabView = new Int32Array(workerData.sab);
  const SLOT_STATE = ${SAB_SLOT_STATE};
  const SLOT_EPOCH = ${SAB_SLOT_EPOCH_STAMP};
  const SLOT_PLUGIN = ${SAB_SLOT_PLUGIN_INDEX};
  const SLOT_HOOK = ${SAB_SLOT_HOOK_INDEX};
  const SLOT_LOW = ${SAB_SLOT_ENTER_MS_LOW};
  const SLOT_HIGH = ${SAB_SLOT_ENTER_MS_HIGH};
  const SLOT_ACCUM = ${SAB_SLOT_ACCUMULATED_GUEST_MS};

  const STATE_IDLE = ${SAB_STATE_IDLE};
  const STATE_EXEC = ${SAB_STATE_EXECUTING_GUEST};
  const STATE_IO = ${SAB_STATE_AWAITING_HOST_IO};
  const TWO_POW_32 = 4294967296;

  function nowSharedMs() {
    return Math.floor(perf.timeOrigin + perf.now());
  }

  function writeEnterMs(ms) {
    const clamped = Math.max(0, Math.floor(ms));
    const high = Math.floor(clamped / TWO_POW_32) | 0;
    const low = clamped | 0;
    Atomics.store(sabView, SLOT_HIGH, high);
    Atomics.store(sabView, SLOT_LOW, low);
  }

  function readEnterMs() {
    let h1 = Atomics.load(sabView, SLOT_HIGH);
    let low = Atomics.load(sabView, SLOT_LOW) >>> 0;
    const h2 = Atomics.load(sabView, SLOT_HIGH);
    if (h1 !== h2) {
      h1 = h2;
      low = Atomics.load(sabView, SLOT_LOW) >>> 0;
    }
    return h1 * TWO_POW_32 + low;
  }

  function beginSeqWrite() {
    const cur = Atomics.load(sabView, SLOT_EPOCH);
    const odd = (cur & 1) === 0 ? ((cur + 1) | 0) : cur;
    Atomics.store(sabView, SLOT_EPOCH, odd);
    return odd;
  }

  function endSeqWrite(odd) {
    Atomics.store(sabView, SLOT_EPOCH, (odd + 1) | 0);
  }

  function markGuestEnter(pluginIdx, hookIdx) {
    const odd = beginSeqWrite();
    Atomics.store(sabView, SLOT_STATE, STATE_IDLE);
    Atomics.store(sabView, SLOT_PLUGIN, pluginIdx | 0);
    Atomics.store(sabView, SLOT_HOOK, hookIdx | 0);
    Atomics.store(sabView, SLOT_ACCUM, 0);
    writeEnterMs(nowSharedMs());
    Atomics.store(sabView, SLOT_STATE, STATE_EXEC);
    endSeqWrite(odd);
  }

  function markHostIoSuspend() {
    const curState = Atomics.load(sabView, SLOT_STATE);
    const enterMs = curState === STATE_EXEC ? readEnterMs() : 0;
    const odd = beginSeqWrite();
    Atomics.store(sabView, SLOT_STATE, STATE_IO);
    if (curState === STATE_EXEC) {
      const elapsed = Math.max(0, nowSharedMs() - enterMs);
      Atomics.add(sabView, SLOT_ACCUM, elapsed | 0);
    }
    endSeqWrite(odd);
  }

  function markHostIoResume(pluginIdx, hookIdx) {
    const odd = beginSeqWrite();
    Atomics.store(sabView, SLOT_PLUGIN, pluginIdx | 0);
    Atomics.store(sabView, SLOT_HOOK, hookIdx | 0);
    writeEnterMs(nowSharedMs());
    Atomics.store(sabView, SLOT_STATE, STATE_EXEC);
    endSeqWrite(odd);
  }

  function markGuestIdleOrAwaitOtherIo(activeMap) {
    let anyAwaitingIo = false;
    for (const other of activeMap.values()) {
      if (!other.settled && other.pendingHostCalls > 0) {
        anyAwaitingIo = true;
        break;
      }
    }
    const odd = beginSeqWrite();
    Atomics.store(sabView, SLOT_STATE, anyAwaitingIo ? STATE_IO : STATE_IDLE);
    if (!anyAwaitingIo) {
      Atomics.store(sabView, SLOT_ACCUM, 0);
    }
    endSeqWrite(odd);
  }

  const HARDENING_SOURCE = ${JSON.stringify(compartmentHardening)};
  const hardeningScript = new vm.Script(HARDENING_SOURCE, { filename: "vmHardening.bootstrap.js" });

  let nextCallId = 1;
  let currentRunningInv = null;
  const pendingHostCallsById = new Map();
  const activeInvocations = new Map();
  const pluginRecords = new Map();

  const ALLOWED_OBJ_PROTO_KEYS = new Set([
    "constructor", "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable",
    "toLocaleString", "toString", "valueOf",
    "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__", "__proto__"
  ]);
  const OVERRIDE_OBJ_KEYS = new Set(["toString", "valueOf", "constructor", "toLocaleString"]);
  const OVERRIDE_ARR_KEYS = new Set(["toString", "toLocaleString", "constructor"]);

  function verifyRealmObjectProto(proto) {
    if (proto === Object.prototype) return;
    if (Reflect.getPrototypeOf(proto) !== null) {
      const e = new TypeError("Non-plain object prototype rejected");
      e.code = "non_plain_prototype_rejected";
      throw e;
    }
    if (Object.getOwnPropertySymbols(proto).length > 0) {
      const e = new TypeError("Symbol property on prototype rejected");
      e.code = "non_plain_prototype_rejected";
      throw e;
    }
    const descs = Object.getOwnPropertyDescriptors(proto);
    if ("toJSON" in descs) {
      const e = new TypeError("Prototype toJSON trap rejected");
      e.code = "tojson_trap_rejected";
      throw e;
    }
    if (!descs.hasOwnProperty || typeof descs.hasOwnProperty.value !== "function") {
      const e = new TypeError("Forged null-proto object rejected");
      e.code = "non_plain_prototype_rejected";
      throw e;
    }
    const frozen = Object.isFrozen(proto);
    const keys = Object.keys(descs);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const d = descs[k];
      if (!ALLOWED_OBJ_PROTO_KEYS.has(k)) {
        const e = new TypeError("Extra property on prototype rejected");
        e.code = (typeof d.get === "function" || typeof d.set === "function")
          ? "getter_setter_toctou"
          : "non_plain_prototype_rejected";
        throw e;
      }
      if (k !== "__proto__" && (typeof d.get === "function" || typeof d.set === "function")) {
        if (!(OVERRIDE_OBJ_KEYS.has(k) && d.configurable === false && frozen)) {
          const e = new TypeError("Accessor on prototype rejected");
          e.code = "getter_setter_toctou";
          throw e;
        }
      }
    }
  }

  function verifyWorkerSidePayload(payload) {
    if (payload === undefined || payload === null || typeof payload === "string" || typeof payload === "number" || typeof payload === "boolean") {
      return payload;
    }
    if (utilTypes.isProxy(payload)) {
      const e = new TypeError("Proxy object rejected at hostCall boundary");
      e.code = "proxy_argument_rejected";
      throw e;
    }
    if (typeof payload !== "object") {
      const e = new TypeError("Non-JSON value rejected at hostCall boundary");
      e.code = "non_plain_prototype_rejected";
      throw e;
    }
    const walk = (node, depth, seen) => {
      if (depth > 64) {
        const e = new TypeError("Payload nesting depth exceeded");
        e.code = "payload_depth_exceeded";
        throw e;
      }
      if (node === null || node === undefined || typeof node !== "object") {
        if (typeof node === "function" || typeof node === "symbol" || typeof node === "bigint") {
          const e = new TypeError("Non-JSON primitive/callable rejected");
          e.code = "non_plain_prototype_rejected";
          throw e;
        }
        return;
      }
      if (utilTypes.isProxy(node)) {
        const e = new TypeError("Proxy object rejected at hostCall boundary");
        e.code = "proxy_argument_rejected";
        throw e;
      }
      if (seen.has(node)) {
        const e = new TypeError("Circular reference rejected");
        e.code = "circular_payload_rejected";
        throw e;
      }
      if (Object.getOwnPropertySymbols(node).length > 0) {
        const e = new TypeError("Symbol property rejected");
        e.code = "non_plain_prototype_rejected";
        throw e;
      }
      const isArr = Array.isArray(node);
      const proto = Reflect.getPrototypeOf(node);
      if (isArr) {
        if (proto !== Array.prototype) {
          if (!proto || typeof proto !== "object") {
            const e = new TypeError("Tampered array prototype rejected");
            e.code = "non_plain_prototype_rejected";
            throw e;
          }
          const pp = Reflect.getPrototypeOf(proto);
          if (!pp || typeof pp !== "object") {
            const e = new TypeError("Tampered array prototype rejected");
            e.code = "non_plain_prototype_rejected";
            throw e;
          }
          verifyRealmObjectProto(pp);
          const pDescs = Object.getOwnPropertyDescriptors(proto);
          if ("toJSON" in pDescs) {
            const e = new TypeError("Array prototype toJSON rejected");
            e.code = "tojson_trap_rejected";
            throw e;
          }
          const frozen = Object.isFrozen(proto);
          for (const [pk, pd] of Object.entries(pDescs)) {
            if (/^\\d+$/.test(pk)) {
              const e = new TypeError("Numeric index on Array prototype rejected");
              e.code = (typeof pd.get === "function" || typeof pd.set === "function")
                ? "getter_setter_toctou"
                : "non_plain_prototype_rejected";
              throw e;
            }
            if (typeof pd.get === "function" || typeof pd.set === "function") {
              if (!(OVERRIDE_ARR_KEYS.has(pk) && pd.configurable === false && frozen)) {
                const e = new TypeError("Accessor on Array prototype rejected");
                e.code = "getter_setter_toctou";
                throw e;
              }
            }
          }
        }
        for (let idx = 0; idx < node.length; idx++) {
          if (!Object.prototype.hasOwnProperty.call(node, idx)) {
            const e = new TypeError("Sparse array hole rejected");
            e.code = "non_plain_prototype_rejected";
            throw e;
          }
        }
      } else if (proto !== null) {
        if (Object.prototype.toString.call(node) !== "[object Object]") {
          const e = new TypeError("Non-plain object instance rejected");
          e.code = "non_plain_prototype_rejected";
          throw e;
        }
        verifyRealmObjectProto(proto);
      }

      const descs = Object.getOwnPropertyDescriptors(node);
      const keys = Object.keys(descs);
      seen.add(node);
      try {
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          if (isArr && k === "length") continue;
          const d = descs[k];
          if (typeof d.get === "function" || typeof d.set === "function") {
            const e = new TypeError("Accessor (getter/setter) rejected at " + k);
            e.code = "getter_setter_toctou";
            throw e;
          }
          if (k === "toJSON") {
            const e = new TypeError("Custom toJSON trap rejected at " + k);
            e.code = "tojson_trap_rejected";
            throw e;
          }
          walk(d.value, depth + 1, seen);
        }
      } finally {
        seen.delete(node);
      }
    };
    walk(payload, 0, new Set());
    return structuredClone(payload);
  }

  function serializeGuestError(err) {
    if (!err || (typeof err !== "object" && typeof err !== "function")) {
      return { kind: "RuntimeError", message: String(err) };
    }
    const code = typeof err.code === "string" ? err.code : undefined;
    const kind = typeof err.kind === "string"
      ? err.kind
      : (typeof err.name === "string" && err.name.length > 0 ? err.name : "RuntimeError");
    const msg = typeof err.message === "string" ? err.message : String(err);
    const mutatedFields = Array.isArray(err.mutatedFields) ? err.mutatedFields.map(String) : undefined;
    const handleId = typeof err.handleId === "string" ? err.handleId : undefined;
    const handleKind = (err.handleKind === "fs" || err.handleKind === "kv" || err.handleKind === "http")
      ? err.handleKind
      : undefined;
    const reason = typeof err.reason === "string" ? err.reason : undefined;
    const capabilityKey = typeof err.capabilityKey === "string" ? err.capabilityKey : undefined;

    if (
      code === "proxy_chain_depth_exceeded" ||
      code === "bind_chain_depth_exceeded" ||
      code === "stack_headroom_exhausted" ||
      code === "getter_setter_toctou" ||
      code === "tojson_trap_rejected" ||
      code === "proxy_argument_rejected" ||
      code === "non_plain_prototype_rejected" ||
      code === "circular_payload_rejected" ||
      code === "payload_depth_exceeded"
    ) {
      return { kind: "VmHardeningViolationError", code, message: msg };
    }
    if (
      kind === "RangeError" &&
      /Maximum call stack size exceeded|stack recursion headroom/i.test(msg)
    ) {
      return {
        kind: "VmHardeningViolationError",
        code: "stack_headroom_exhausted",
        message: msg
      };
    }
    if (kind === "PostApprovalMutationError" || code === "post_approval_mutation") {
      return {
        kind: "PostApprovalMutationError",
        mutatedFields: mutatedFields || ["input"],
        message: msg
      };
    }
    return {
      kind,
      ...(code ? { code } : {}),
      ...(handleId ? { handleId } : {}),
      ...(handleKind ? { handleKind } : {}),
      ...(reason ? { reason } : {}),
      ...(capabilityKey ? { capabilityKey } : {}),
      message: msg
    };
  }

  function schedulePostGuestTurnCheck(inv) {
    if (inv.settled) return;
    // Wait one macrotask turn so all synchronous guest frames AND nested async/await microtasks
    // run under STATE_EXEC (catching infinite microtask loops via SAB!), then either:
    //   (a) re-suspend to STATE_IO if inv.pendingHostCalls > 0 (e.g. Promise.all partial completion), or
    //   (b) arm the 2-tick stalled() deadlock detector if inv.pendingHostCalls === 0.
    hostSetImmediate(() => {
      Promise.resolve().then(() => {
        if (inv.settled) return;
        if (inv.pendingHostCalls > 0) {
          markHostIoSuspend();
          return;
        }
        if (inv.stallCheckScheduled) return;
        inv.stallCheckScheduled = true;
        hostSetImmediate(() => {
          Promise.resolve().then(() => {
            inv.stallCheckScheduled = false;
            if (inv.settled) return;
            if (inv.pendingHostCalls > 0) {
              markHostIoSuspend();
              return;
            }
            inv.settleError({
              kind: "ModPromiseStalledError",
              drainedMacrotaskTicks: 2,
              pendingHostCalls: 0,
              message:
                "Guest mod '" +
                inv.pluginId +
                "' (" +
                inv.hookName +
                ") stalled with an unresolved Promise and 0 pending hostCalls across 2 macrotask drain ticks."
            });
          });
        });
      });
    });
  }

  function createCompartmentBridge(pluginId, getFallbackInv) {
    // CRITICAL: NEVER reject with an outer-realm Error across the vm boundary!
    // Always resolve a primitive JSON string envelope so inner-realm invokeHost constructs inner Errors.
    const issueHostCall = (callKind, target, rawPayload) => {
      const inv = currentRunningInv || (getFallbackInv && getFallbackInv());
      if (!inv || inv.settled) {
        return Promise.resolve(
          JSON.stringify({
            ok: false,
            error: {
              kind: "ModWorkerError",
              code: "execution_failed",
              message: "Host call issued outside active mod invocation"
            }
          })
        );
      }
      let safePayload;
      try {
        safePayload = verifyWorkerSidePayload(rawPayload);
      } catch (err) {
        return Promise.resolve(
          JSON.stringify({
            ok: false,
            error: serializeGuestError(err)
          })
        );
      }
      const callId = nextCallId++;
      inv.pendingHostCalls += 1;
      markHostIoSuspend();
      return new Promise((resolve) => {
        pendingHostCallsById.set(callId, { inv, resolve });
        parentPort.postMessage({
          type: "host_call",
          callId,
          reqId: inv.reqId,
          pluginId,
          callKind,
          target,
          payload: safePayload
        });
      });
    };

    return { issueHostCall };
  }

  const COMPARTMENT_INIT_SOURCE = \`(function(pluginId, initialStateJson, availableToolsJson, hostIssueCall, batchExtras) {
    "use strict";
    // Capture ALL intrinsics lexically before any guest code runs!
    const OrigObject = Object;
    const objFreeze = Object.freeze;
    const objCreate = Object.create;
    const objKeys = Object.keys;
    const objDefineProperty = Object.defineProperty;
    const objGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
    const reflectGet = Reflect.get;
    const jsonParse = JSON.parse;
    const jsonStringify = JSON.stringify;
    const ErrorCtor = Error;
    const TypeErrorCtor = TypeError;
    const RangeErrorCtor = RangeError;
    const StringFn = String;
    const BooleanFn = Boolean;
    const MapCtor = Map;
    const mapGet = Function.prototype.call.bind(Map.prototype.get);
    const mapSet = Function.prototype.call.bind(Map.prototype.set);
    const mapValues = Function.prototype.call.bind(Map.prototype.values);
    const WeakMapCtor = WeakMap;
    const wmGet = Function.prototype.call.bind(WeakMap.prototype.get);
    const wmSet = Function.prototype.call.bind(WeakMap.prototype.set);
    const ProxyCtor = Proxy;

    const stateObj = initialStateJson ? jsonParse(initialStateJson) : {};
    const toolSpecs = jsonParse(availableToolsJson);
    const registeredTools = new MapCtor();
    const beforeHooks = [];
    const afterHooks = [];

    const invokeHost = async (callKind, target, rawPayload) => {
      __oaRoomFor();
      if (rawPayload !== undefined) {
        __oaAssertPlainGuestPayload(rawPayload);
      }
      let rawEnvelopeJson;
      try {
        rawEnvelopeJson = await hostIssueCall(callKind, target, rawPayload);
      } catch (_) {
        // Never touch or rethrow an outer-realm exception!
        throw new ErrorCtor("Host capability call failed");
      }
      const env = jsonParse(StringFn(rawEnvelopeJson));
      if (!env.ok) {
        const eObj = env.error || {};
        const err = new ErrorCtor(StringFn(eObj.message || "Host capability call failed"));
        err.name = StringFn(eObj.kind || "HostCallError");
        if (typeof eObj.code === "string") err.code = eObj.code;
        if (typeof eObj.handleId === "string") err.handleId = eObj.handleId;
        if (typeof eObj.handleKind === "string") err.handleKind = eObj.handleKind;
        if (typeof eObj.reason === "string") err.reason = eObj.reason;
        if (typeof eObj.capabilityKey === "string") err.capabilityKey = eObj.capabilityKey;
        throw err;
      }
      return env.value;
    };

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

    const nsMap = objCreate(null);
    const rootTools = objCreate(null);
    for (let i = 0; i < toolSpecs.length; i++) {
      const s = toolSpecs[i];
      const fn = async (args) => {
        return await invokeHost("tool", s.key, args === undefined ? {} : args);
      };
      if (s.namespace) {
        if (!nsMap[s.namespace]) nsMap[s.namespace] = objCreate(null);
        nsMap[s.namespace][s.name] = fn;
      } else {
        rootTools[s.name] = fn;
      }
    }
    const nsKeys = objKeys(nsMap);
    for (let i = 0; i < nsKeys.length; i++) {
      const ns = nsKeys[i];
      const frozenNs = objFreeze(nsMap[ns]);
      rootTools[ns] = batchExtras
        ? makeUnknownProxy("tools." + ns + ".", frozenNs, objKeys(nsMap[ns]))
        : frozenNs;
    }
    const frozenRoot = objFreeze(rootTools);
    const exposedTools = batchExtras
      ? makeUnknownProxy("tools.", frozenRoot, objKeys(rootTools))
      : frozenRoot;

    const handlesApi = objFreeze({
      readText: async (handleId) => await invokeHost("handle_fs_read", StringFn(handleId), {}),
      writeText: async (handleId, content) =>
        await invokeHost("handle_fs_write", StringFn(handleId), { content: StringFn(content) }),
      kvGet: async (handleId, key) =>
        await invokeHost("handle_kv_get", StringFn(handleId), { key: StringFn(key) }),
      kvSet: async (handleId, key, value) =>
        await invokeHost("handle_kv_set", StringFn(handleId), { key: StringFn(key), value }),
      kvDelete: async (handleId, key) =>
        await invokeHost("handle_kv_del", StringFn(handleId), { key: StringFn(key) }),
      http: async (handleId, req) =>
        await invokeHost("handle_http", StringFn(handleId), req === undefined ? { path: "/" } : req)
    });

    const dollar = objFreeze({
      pluginId,
      state: stateObj,
      tools: exposedTools,
      handles: handlesApi,
      registerTool: (spec) => {
        if (!spec || typeof spec.name !== "string" || !spec.name.trim() || typeof spec.execute !== "function") {
          throw new TypeErrorCtor("$.registerTool requires { name: string, execute: function }");
        }
        mapSet(registeredTools, spec.name.trim(), {
          name: spec.name.trim(),
          description: typeof spec.description === "string" ? spec.description : "",
          execute: spec.execute,
          compensate: typeof spec.compensate === "function" ? spec.compensate : null
        });
      },
      hook: (stage, fn) => {
        if (typeof fn !== "function") {
          throw new TypeErrorCtor("$.hook requires a callback function");
        }
        if (stage === "execute.before") {
          beforeHooks.push(fn);
        } else if (stage === "execute.after") {
          afterHooks.push(fn);
        } else {
          throw new TypeErrorCtor("Unsupported Tier-2 hook stage: " + StringFn(stage));
        }
      }
    });

    const defGlobal = (k, v) =>
      objDefineProperty(globalThis, k, { value: v, writable: false, configurable: false, enumerable: true });
    defGlobal("$", dollar);
    defGlobal("tools", exposedTools);

    if (batchExtras) {
      const logFn = batchExtras.onLog;
      const storeFn = batchExtras.onStore;
      const loadFn = batchExtras.onLoad;
      const fmt = (args) =>
        args.map((a) => (typeof a === "string" ? a : (jsonStringify(a) ?? StringFn(a)))).join(" ");
      defGlobal("console", objFreeze({
        log: (...a) => logFn(fmt(a)),
        info: (...a) => logFn(fmt(a)),
        warn: (...a) => logFn("[warn] " + fmt(a)),
        error: (...a) => logFn("[error] " + fmt(a))
      }));
      const runCheckpoint = (label, summary) => {
        if (typeof label !== "string" || label.trim().length === 0) {
          throw new TypeErrorCtor("checkpoint(label, summary?) requires a non-empty string label.");
        }
        const serialized = summary === undefined ? "" : (jsonStringify(summary) ?? "");
        return invokeHost("batch_checkpoint", label.trim(), { summaryJson: serialized }).then(() => summary);
      };
      defGlobal("checkpoint", runCheckpoint);
      defGlobal("code", objFreeze({ checkpoint: runCheckpoint }));
      defGlobal("search", async (query) => {
        const q = typeof query === "string" ? query.trim().toLowerCase() : "";
        const out = [];
        for (let i = 0; i < toolSpecs.length; i++) {
          const s = toolSpecs[i];
          const desc = typeof s.description === "string" ? s.description : "";
          if (!q || s.key.toLowerCase().includes(q) || desc.toLowerCase().includes(q)) {
            out.push({ tool: s.key, description: desc });
          }
        }
        return out;
      });
      defGlobal("store", (key, value) => {
        if (typeof key !== "string" || key.trim().length === 0) {
          throw new TypeErrorCtor("store(key, value) requires a non-empty string key.");
        }
        const serialized = jsonStringify(value === undefined ? null : value);
        if (serialized === undefined) {
          throw new TypeErrorCtor("store(key, value) requires a JSON-serializable value.");
        }
        const parsed = jsonParse(storeFn(key, serialized));
        if (!parsed.ok) {
          const err = new RangeErrorCtor(StringFn(parsed.message));
          err.name = "SessionStoreQuotaExceeded";
          throw err;
        }
        return value;
      });
      defGlobal("load", (key) => {
        if (typeof key !== "string" || key.trim().length === 0) return undefined;
        const raw = loadFn(key);
        return raw === undefined ? undefined : jsonParse(raw);
      });
    } else {
      defGlobal("console", objFreeze({ log: () => {}, info: () => {}, warn: () => {}, error: () => {} }));
    }

    function wrapPostApprovalImmutable(val, prefix, proxyMemo) {
      if (val === null || typeof val !== "object") return val;
      const cached = wmGet(proxyMemo, val);
      if (cached !== undefined) return cached;

      const fail = (prop) => {
        const field = prefix ? (prefix + "." + StringFn(prop)) : StringFn(prop);
        const err = new TypeErrorCtor("Post-approval mutation of '" + field + "' is forbidden in execute.before");
        err.name = "PostApprovalMutationError";
        err.code = "post_approval_mutation";
        err.mutatedFields = [field];
        throw err;
      };

      const childPrefix = (prop) => {
        const p = StringFn(prop);
        return prefix ? (prefix + "." + p) : p;
      };

      const proxy = new ProxyCtor(val, {
        get(t, p) {
          const v = reflectGet(t, p, t);
          if (v !== null && typeof v === "object") {
            return wrapPostApprovalImmutable(v, childPrefix(p), proxyMemo);
          }
          return v;
        },
        getOwnPropertyDescriptor(t, p) {
          const desc = objGetOwnPropertyDescriptor(t, p);
          if (!desc) return undefined;
          if ("value" in desc && desc.value !== null && typeof desc.value === "object") {
            return {
              value: wrapPostApprovalImmutable(desc.value, childPrefix(p), proxyMemo),
              writable: desc.writable,
              enumerable: desc.enumerable,
              configurable: desc.configurable
            };
          }
          return desc;
        },
        set(_t, p) { fail(p); },
        defineProperty(_t, p) { fail(p); },
        deleteProperty(_t, p) { fail(p); },
        setPrototypeOf() { fail("__proto__"); },
        preventExtensions() { fail("__extensible__"); }
      });

      wmSet(proxyMemo, val, proxy);
      return proxy;
    }

    return objFreeze({
      getToolsMeta: () => {
        const out = [];
        for (const t of mapValues(registeredTools)) {
          out.push({ name: t.name, description: t.description, hasCompensate: BooleanFn(t.compensate) });
        }
        return out;
      },
      getHooksCounts: () => ({ before: beforeHooks.length, after: afterHooks.length }),
      snapshotStateJson: () => {
        __oaAssertPlainGuestPayload(stateObj);
        return jsonStringify(stateObj);
      },
      invokeTool: async (toolName, mode, argsJson, forwardJson, compMetaJson) => {
        const entry = mapGet(registeredTools, toolName);
        if (!entry) {
          throw new ErrorCtor("Unknown mod tool: " + toolName);
        }
        const args = argsJson ? jsonParse(argsJson) : {};
        if (mode === "compensate") {
          if (!entry.compensate) {
            throw new ErrorCtor("Mod tool '" + toolName + "' has no compensate handler");
          }
          const fwd = forwardJson ? jsonParse(forwardJson) : null;
          const meta = compMetaJson ? jsonParse(compMetaJson) : { stepIndex: 0, failureReason: "" };
          const res = await entry.compensate(args, fwd, meta);
          return res === undefined ? null : __oaAssertPlainGuestPayload(res);
        }
        const out = await entry.execute(args, dollar);
        return out === undefined ? null : __oaAssertPlainGuestPayload(out);
      },
      invokeHook: async (stage, hookOrdinal, eventJson, postApprovalImmutable) => {
        const list = stage === "execute.before" ? beforeHooks : afterHooks;
        const fn = list[hookOrdinal];
        if (!fn) return null;
        const parsedEvent = jsonParse(eventJson);
        const targetEvent = postApprovalImmutable
          ? wrapPostApprovalImmutable(parsedEvent, "", new WeakMapCtor())
          : parsedEvent;
        await fn(targetEvent);
        return __oaAssertPlainGuestPayload(parsedEvent.input);
      },
      probeGlobals: () => ({
        hasProcess: typeof globalThis.process !== "undefined",
        hasRequire: typeof globalThis.require !== "undefined",
        hasFs: typeof globalThis.fs !== "undefined",
        hasChildProcess: typeof globalThis.child_process !== "undefined",
        hasFetch: typeof globalThis.fetch !== "undefined",
        hasWebSocket: typeof globalThis.WebSocket !== "undefined",
        hasSharedArrayBuffer: typeof globalThis.SharedArrayBuffer !== "undefined",
        objectProtoFrozen: OrigObject.isFrozen(OrigObject.prototype),
        arrayProtoFrozen: OrigObject.isFrozen(Array.prototype),
        functionProtoFrozen: OrigObject.isFrozen(Function.prototype),
        promiseProtoFrozen: OrigObject.isFrozen(Promise.prototype)
      })
    });
  })\`;

  const compartmentInitScript = new vm.Script(COMPARTMENT_INIT_SOURCE, {
    filename: "modWorker.compartmentInit.js"
  });

  const rewriteDynamicImport = ${rewriteDynamicImportExpressions.toString()};
  function transformSimpleEsmModSource(rawCode) {
    let transformed = rewriteDynamicImport(rawCode);
    transformed = transformed.replace(/^\\s*export\\s+default\\s+/gm, "globalThis.__oaModDefault = ");
    transformed = transformed.replace(
      /^\\s*export\\s+(async\\s+)?function\\s+activate\\b/gm,
      "globalThis.__oaModActivate = $1function activate"
    );
    return \`(async () => {\\n"use strict";\\n\${transformed}\\n  const entryFn = globalThis.__oaModDefault || globalThis.__oaModActivate;\\n  if (typeof entryFn === "function") { await entryFn($); }\\n})()\`;
  }

  function runTrackedInvocation(reqId, pluginId, hookName, pluginSlotIndex, hookSlotIndex, startAsyncFn, onDone) {
    const inv = {
      reqId,
      pluginId,
      hookName,
      pluginSlotIndex,
      hookSlotIndex,
      pendingHostCalls: 0,
      settled: false,
      stallCheckScheduled: false,
      settleOk: (val) => {
        if (inv.settled) return;
        inv.settled = true;
        activeInvocations.delete(reqId);
        if (currentRunningInv === inv) currentRunningInv = null;
        markGuestIdleOrAwaitOtherIo(activeInvocations);
        onDone(null, val);
      },
      settleError: (errShape) => {
        if (inv.settled) return;
        inv.settled = true;
        activeInvocations.delete(reqId);
        if (currentRunningInv === inv) currentRunningInv = null;
        markGuestIdleOrAwaitOtherIo(activeInvocations);
        onDone(errShape, undefined);
      }
    };
    activeInvocations.set(reqId, inv);
    const prevInv = currentRunningInv;
    currentRunningInv = inv;
    markGuestEnter(pluginSlotIndex, hookSlotIndex);

    let promise;
    try {
      promise = Promise.resolve(startAsyncFn(inv));
    } catch (syncErr) {
      currentRunningInv = prevInv;
      inv.settleError(serializeGuestError(syncErr));
      return;
    }

    promise.then(
      (val) => inv.settleOk(val),
      (err) => inv.settleError(serializeGuestError(err))
    );

    schedulePostGuestTurnCheck(inv);
  }

  parentPort.on("message", (msg) => {
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "host_call_reply") {
      const pending = pendingHostCallsById.get(msg.callId);
      if (!pending) return;
      pendingHostCallsById.delete(msg.callId);
      const inv = pending.inv;
      if (inv.settled) return;
      inv.pendingHostCalls = Math.max(0, inv.pendingHostCalls - 1);
      currentRunningInv = inv;
      markHostIoResume(inv.pluginSlotIndex, inv.hookSlotIndex);
      pending.resolve(
        JSON.stringify({
          ok: Boolean(msg.ok),
          value: msg.value === undefined ? null : msg.value,
          error: msg.error
        })
      );
      schedulePostGuestTurnCheck(inv);
      return;
    }

    if (msg.type === "load_plugin") {
      let fallbackInv = null;
      const ctx = vm.createContext(Object.create(null), {
        codeGeneration: { strings: false, wasm: false }
      });
      let hardenedHandles;
      try {
        hardenedHandles = hardeningScript.runInContext(ctx);
      } catch (err) {
        parentPort.postMessage({
          type: "plugin_loaded",
          reqId: msg.reqId,
          ok: false,
          error: serializeGuestError(err)
        });
        return;
      }

      const bridge = createCompartmentBridge(msg.pluginId, () => fallbackInv);
      const initFn = compartmentInitScript.runInContext(ctx);
      const initialStateJson = msg.initialState === undefined ? "" : JSON.stringify(msg.initialState);
      const controller = initFn(
        msg.pluginId,
        initialStateJson,
        JSON.stringify(msg.availableTools || []),
        bridge.issueHostCall,
        null
      );

      let modScript;
      try {
        modScript = new vm.Script(transformSimpleEsmModSource(msg.code), {
          filename: msg.pluginId + ".mod.js",
          importModuleDynamically: () => hardenedHandles.rejectDynamicImport()
        });
      } catch (syntaxErr) {
        parentPort.postMessage({
          type: "plugin_loaded",
          reqId: msg.reqId,
          ok: false,
          error: serializeGuestError(syntaxErr)
        });
        return;
      }

      runTrackedInvocation(
        msg.reqId,
        msg.pluginId,
        "activate",
        msg.pluginSlotIndex,
        msg.hookSlotBase,
        (inv) => {
          fallbackInv = inv;
          return modScript.runInContext(ctx);
        },
        (errShape) => {
          if (errShape) {
            parentPort.postMessage({
              type: "plugin_loaded",
              reqId: msg.reqId,
              ok: false,
              error: errShape
            });
            return;
          }
          let committedState = {};
          try {
            committedState = JSON.parse(controller.snapshotStateJson());
          } catch (snapErr) {
            parentPort.postMessage({
              type: "plugin_loaded",
              reqId: msg.reqId,
              ok: false,
              error: serializeGuestError(snapErr)
            });
            return;
          }

          const rawTools = controller.getToolsMeta();
          const counts = controller.getHooksCounts();
          let slotCursor = msg.hookSlotBase + 1;
          const toolsMeta = rawTools.map((t) => ({
            name: t.name,
            description: t.description,
            hasCompensate: t.hasCompensate,
            hookSlotIndex: slotCursor++
          }));
          const hooksMeta = [];
          const hookOrdinalBySlot = new Map();
          for (let i = 0; i < counts.before; i++) {
            const idx = slotCursor++;
            hooksMeta.push({ stage: "execute.before", hookSlotIndex: idx });
            hookOrdinalBySlot.set(idx, i);
          }
          for (let i = 0; i < counts.after; i++) {
            const idx = slotCursor++;
            hooksMeta.push({ stage: "execute.after", hookSlotIndex: idx });
            hookOrdinalBySlot.set(idx, i);
          }

          pluginRecords.set(msg.pluginId, {
            ctx,
            modScript,
            hardenedHandles,
            controller,
            hookOrdinalBySlot,
            setFallbackInv: (inv) => {
              fallbackInv = inv;
            }
          });

          parentPort.postMessage({
            type: "plugin_loaded",
            reqId: msg.reqId,
            ok: true,
            tools: toolsMeta,
            hooks: hooksMeta,
            committedState
          });
        }
      );
      return;
    }

    if (msg.type === "invoke_tool") {
      const rec = pluginRecords.get(msg.pluginId);
      if (!rec) {
        parentPort.postMessage({
          type: "invocation_result",
          reqId: msg.reqId,
          ok: false,
          error: { kind: "UnknownPluginError", message: "Plugin not loaded in modWorker: " + msg.pluginId }
        });
        return;
      }
      const argsJson = JSON.stringify(msg.args === undefined ? {} : msg.args);
      const forwardJson = msg.forwardResult === undefined ? "" : JSON.stringify(msg.forwardResult);
      const compMetaJson = msg.compensateMeta === undefined ? "" : JSON.stringify(msg.compensateMeta);

      runTrackedInvocation(
        msg.reqId,
        msg.pluginId,
        msg.toolName,
        msg.pluginSlotIndex,
        msg.hookSlotIndex,
        (inv) => {
          rec.setFallbackInv(inv);
          return rec.controller.invokeTool(msg.toolName, msg.mode, argsJson, forwardJson, compMetaJson);
        },
        (errShape, value) => {
          if (errShape) {
            parentPort.postMessage({
              type: "invocation_result",
              reqId: msg.reqId,
              ok: false,
              error: errShape
            });
            return;
          }
          let committedState = undefined;
          try {
            committedState = JSON.parse(rec.controller.snapshotStateJson());
          } catch (snapErr) {
            parentPort.postMessage({
              type: "invocation_result",
              reqId: msg.reqId,
              ok: false,
              error: serializeGuestError(snapErr)
            });
            return;
          }
          parentPort.postMessage({
            type: "invocation_result",
            reqId: msg.reqId,
            ok: true,
            value,
            committedState
          });
        }
      );
      return;
    }

    if (msg.type === "invoke_hook") {
      const rec = pluginRecords.get(msg.pluginId);
      if (!rec) {
        parentPort.postMessage({
          type: "invocation_result",
          reqId: msg.reqId,
          ok: false,
          error: { kind: "UnknownPluginError", message: "Plugin not loaded in modWorker: " + msg.pluginId }
        });
        return;
      }
      const ordinal = rec.hookOrdinalBySlot.get(msg.hookSlotIndex) ?? 0;
      const eventJson = JSON.stringify(msg.event);

      runTrackedInvocation(
        msg.reqId,
        msg.pluginId,
        msg.stage,
        msg.pluginSlotIndex,
        msg.hookSlotIndex,
        (inv) => {
          rec.setFallbackInv(inv);
          return rec.controller.invokeHook(msg.stage, ordinal, eventJson, Boolean(msg.postApprovalImmutable));
        },
        (errShape, value) => {
          if (errShape) {
            parentPort.postMessage({
              type: "invocation_result",
              reqId: msg.reqId,
              ok: false,
              error: errShape
            });
            return;
          }
          let committedState = undefined;
          try {
            committedState = JSON.parse(rec.controller.snapshotStateJson());
          } catch (snapErr) {
            parentPort.postMessage({
              type: "invocation_result",
              reqId: msg.reqId,
              ok: false,
              error: serializeGuestError(snapErr)
            });
            return;
          }
          parentPort.postMessage({
            type: "invocation_result",
            reqId: msg.reqId,
            ok: true,
            value,
            committedState
          });
        }
      );
      return;
    }

    if (msg.type === "probe_env") {
      const rec = pluginRecords.get(msg.pluginId);
      if (!rec) {
        parentPort.postMessage({
          type: "invocation_result",
          reqId: msg.reqId,
          ok: false,
          error: { kind: "UnknownPluginError", message: "Plugin not loaded: " + msg.pluginId }
        });
        return;
      }
      parentPort.postMessage({
        type: "invocation_result",
        reqId: msg.reqId,
        ok: true,
        value: {
          workerEnvKeysCount: envKeysCount,
          compartment: rec.controller.probeGlobals()
        }
      });
      return;
    }

    if (msg.type === "eval_batch") {
      let batchInv = null;
      const batchLogs = [];
      const storeMap = new Map(Array.isArray(msg.initialStoreEntries) ? msg.initialStoreEntries : []);
      const maxStoreBytes = typeof msg.maxStoreBytes === "number" ? msg.maxStoreBytes : 1048576;

      const ctx = vm.createContext(Object.create(null), {
        codeGeneration: { strings: false, wasm: false }
      });
      let hardenedHandles;
      try {
        hardenedHandles = hardeningScript.runInContext(ctx);
      } catch (err) {
        parentPort.postMessage({
          type: "invocation_result",
          reqId: msg.reqId,
          ok: false,
          error: serializeGuestError(err)
        });
        return;
      }

      const bridge = createCompartmentBridge(msg.pluginId, () => batchInv);
      const initFn = compartmentInitScript.runInContext(ctx);
      initFn(
        msg.pluginId,
        "",
        JSON.stringify(msg.availableTools || []),
        bridge.issueHostCall,
        {
          onLog: (line) => {
            if (batchLogs.length < 200) batchLogs.push(String(line));
          },
          onStore: (k, serialized) => {
            let bytes = BufferRef.byteLength(k, "utf8") + BufferRef.byteLength(serialized, "utf8");
            for (const [ek, ev] of storeMap.entries()) {
              if (ek === k) continue;
              bytes += BufferRef.byteLength(ek, "utf8") + BufferRef.byteLength(ev, "utf8");
            }
            if (bytes > maxStoreBytes) {
              return JSON.stringify({
                ok: false,
                message: "Session store quota exceeded (" + bytes + " bytes > " + maxStoreBytes + " bytes max)."
              });
            }
            storeMap.set(k, serialized);
            return JSON.stringify({ ok: true });
          },
          onLoad: (k) => storeMap.get(k)
        }
      );

      let script;
      try {
        script = new vm.Script("(async () => {\\n'use strict';\\n" + rewriteDynamicImport(msg.code) + "\\n})()", {
          filename: "execute_batch.modWorker.js",
          importModuleDynamically: () => hardenedHandles.rejectDynamicImport()
        });
      } catch (syntaxErr) {
        parentPort.postMessage({
          type: "invocation_result",
          reqId: msg.reqId,
          ok: false,
          error: serializeGuestError(syntaxErr)
        });
        return;
      }

      runTrackedInvocation(
        msg.reqId,
        msg.pluginId,
        "execute_batch",
        msg.pluginSlotIndex,
        msg.hookSlotIndex,
        (inv) => {
          batchInv = inv;
          return script.runInContext(ctx);
        },
        (errShape, value) => {
          void script;
          void hardenedHandles;
          if (errShape) {
            parentPort.postMessage({
              type: "invocation_result",
              reqId: msg.reqId,
              ok: false,
              logs: batchLogs,
              storeEntries: Array.from(storeMap.entries()),
              error: errShape
            });
            return;
          }
          let safeVal = null;
          try {
            safeVal = value === undefined ? null : verifyWorkerSidePayload(value);
          } catch (valErr) {
            parentPort.postMessage({
              type: "invocation_result",
              reqId: msg.reqId,
              ok: false,
              logs: batchLogs,
              storeEntries: Array.from(storeMap.entries()),
              error: serializeGuestError(valErr)
            });
            return;
          }
          parentPort.postMessage({
            type: "invocation_result",
            reqId: msg.reqId,
            ok: true,
            value: safeVal,
            logs: batchLogs,
            storeEntries: Array.from(storeMap.entries())
          });
        }
      );
    }
  });

  parentPort.postMessage({ type: "ready", envKeysCount });
})();`
}

/**
 * Attaches an isolated in-process `MessagePort` endpoint using synchronous `createRequire`
 * and an isolated `process` view (`__oaInProcessPortMode: true`) so host globals are never mutated.
 */
export function attachModWorkerEntryPort(port: MessagePort, init: ModWorkerInitData): void {
  const realRequire = nodeModule.createRequire(import.meta.url)
  const inProcessInit: ModWorkerInitData = {
    ...init,
    __oaInProcessPortMode: true
  }
  const isolatedProcess = Object.create(process, {
    env: { value: Object.freeze({}), enumerable: true, configurable: false, writable: false }
  }) as NodeJS.Process
  const src = buildModWorkerThreadEvalSource({
    maxProxyDepth: init.maxProxyDepth,
    maxBindDepth: init.maxBindDepth,
    stackHeadroomFrames: init.stackHeadroomFrames
  })
  const fn = new Function("require", "process", "setImmediate", "performance", "Buffer", src)
  fn(
    (id: string) => {
      if (id === "node:worker_threads") {
        return { parentPort: port, workerData: inProcessInit }
      }
      return realRequire(id)
    },
    isolatedProcess,
    setImmediate,
    performance,
    Buffer
  )
}

if (
  !isMainThread &&
  parentPort !== null &&
  typeof workerData === "object" &&
  workerData !== null &&
  (workerData as ModWorkerInitData).__oaModWorkerAutoStart === true
) {
  const init = workerData as ModWorkerInitData
  const requireFn = nodeModule.createRequire(import.meta.url)
  const evalFn = new Function(
    "require",
    buildModWorkerThreadEvalSource({
      maxProxyDepth: init.maxProxyDepth,
      maxBindDepth: init.maxBindDepth,
      stackHeadroomFrames: init.stackHeadroomFrames
    })
  )
  evalFn(requireFn)
}
