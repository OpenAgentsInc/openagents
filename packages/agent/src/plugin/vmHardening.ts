// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — PLG-03 #14930 VM compartment hardening, TC39 override-mistake intrinsics, Proxy/bind chain caps, roomFor(4096) & TOCTOU/post-approval guards)
import { types as nodeUtilTypes } from "node:util"
import { Effect, Schema } from "effect"

export const VM_MAX_PROXY_CHAIN_DEPTH = 4096 as const
export const VM_MAX_BIND_CHAIN_DEPTH = 4096 as const
export const VM_STACK_HEADROOM_FRAMES = 4096 as const
export const VM_MAX_PAYLOAD_NESTING_DEPTH = 64 as const

export const VM_HARDENING_VIOLATION_CODES = [
  "proxy_chain_depth_exceeded",
  "bind_chain_depth_exceeded",
  "stack_headroom_exhausted",
  "getter_setter_toctou",
  "tojson_trap_rejected",
  "proxy_argument_rejected",
  "non_plain_prototype_rejected",
  "circular_payload_rejected",
  "payload_depth_exceeded",
  "intrinsic_mutation_rejected"
] as const

export type VmHardeningViolationCode = (typeof VM_HARDENING_VIOLATION_CODES)[number]

export class VmHardeningViolationError extends Schema.TaggedError<VmHardeningViolationError>()(
  "VmHardeningViolationError",
  {
    code: Schema.Literals(VM_HARDENING_VIOLATION_CODES),
    pluginId: Schema.optionalKey(Schema.String),
    hookName: Schema.optionalKey(Schema.String),
    propertyPath: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

export class PostApprovalMutationError extends Schema.TaggedError<PostApprovalMutationError>()(
  "PostApprovalMutationError",
  {
    pluginId: Schema.optionalKey(Schema.String),
    toolName: Schema.String,
    mutatedFields: Schema.Array(Schema.String),
    message: Schema.String
  }
) {}

export class ModPromiseStalledError extends Schema.TaggedError<ModPromiseStalledError>()(
  "ModPromiseStalledError",
  {
    pluginId: Schema.String,
    hookName: Schema.String,
    drainedMacrotaskTicks: Schema.Number,
    pendingHostCalls: Schema.Number,
    message: Schema.String
  }
) {}

export interface HardeningAttributionMeta {
  readonly pluginId?: string | undefined
  readonly hookName?: string | undefined
}

const HOST_OBJECT_PROTO = Object.prototype
const HOST_ARRAY_PROTO = Array.prototype
const HOST_ARRAY_IS_ARRAY = Array.isArray
const HOST_REFLECT_GET_PROTO = Reflect.getPrototypeOf
const HOST_REFLECT_GET = Reflect.get
const HOST_OBJ_GET_OWN_PROP_DESCS = Object.getOwnPropertyDescriptors
const HOST_OBJ_GET_OWN_PROP_DESC = Object.getOwnPropertyDescriptor
const HOST_OBJ_GET_OWN_PROP_SYMBOLS = Object.getOwnPropertySymbols
const HOST_OBJ_HAS_OWN = Object.prototype.hasOwnProperty
const HOST_OBJ_IS_FROZEN = Object.isFrozen
const HOST_OBJ_FREEZE = Object.freeze
const OBJECT_TO_STRING = Object.prototype.toString

const STANDARD_OBJECT_PROTO_KEYS: ReadonlySet<string> = new Set([
  "constructor",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "toString",
  "valueOf",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
  "__proto__"
])

const OVERRIDE_MISTAKE_OBJECT_KEYS: ReadonlySet<string> = new Set([
  "toString",
  "valueOf",
  "constructor",
  "toLocaleString"
])

const OVERRIDE_MISTAKE_ARRAY_KEYS: ReadonlySet<string> = new Set([
  "toString",
  "toLocaleString",
  "constructor"
])

const ALLOWED_ARRAY_PROTO_SYMBOL_DESCRIPTIONS: ReadonlySet<string> = new Set([
  "Symbol.iterator",
  "Symbol.unscopables"
])

function probeStackFrames(remaining: number): number {
  if (remaining <= 0) {
    return 0
  }
  return (probeStackFrames(remaining - 1) + 1) | 0
}

/**
 * Probes `frames` (default `4,096`) real JS/V8 call-stack frames before crossing a
 * guest <-> host transition (`Claude Mods` `roomFor(4096)`). Converts `RangeError`
 * stack overflows into deterministic `VmHardeningViolationError`.
 */
export function roomFor(
  frames: number = VM_STACK_HEADROOM_FRAMES,
  meta?: HardeningAttributionMeta
): void {
  const targetFrames = Math.max(1, Math.min(32_768, Math.floor(frames)))
  try {
    const probed = probeStackFrames(targetFrames)
    if (probed < targetFrames) {
      throw new VmHardeningViolationError({
        code: "stack_headroom_exhausted",
        ...(meta?.pluginId !== undefined ? { pluginId: meta.pluginId } : {}),
        ...(meta?.hookName !== undefined ? { hookName: meta.hookName } : {}),
        message: `Insufficient V8 stack headroom: required ${targetFrames} frames.`
      })
    }
  } catch (err) {
    if (err instanceof VmHardeningViolationError) {
      throw err
    }
    throw new VmHardeningViolationError({
      code: "stack_headroom_exhausted",
      ...(meta?.pluginId !== undefined ? { pluginId: meta.pluginId } : {}),
      ...(meta?.hookName !== undefined ? { hookName: meta.hookName } : {}),
      message: `Stack recursion headroom exhausted before host boundary (roomFor(${targetFrames}) failed).`
    })
  }
}

function classifyRealmObjectPrototype(
  proto: object
): "valid" | "getter_setter_toctou" | "tojson_trap_rejected" | "non_plain_prototype_rejected" {
  if ( proto === HOST_OBJECT_PROTO) {
    return "valid"
  }
  if (HOST_REFLECT_GET_PROTO(proto) !== null) {
    return "non_plain_prototype_rejected"
  }
  if (HOST_OBJ_GET_OWN_PROP_SYMBOLS(proto).length > 0) {
    return "non_plain_prototype_rejected"
  }
  const protoDescs = HOST_OBJ_GET_OWN_PROP_DESCS(proto)
  if (HOST_OBJ_HAS_OWN.call(protoDescs, "toJSON")) {
    return "tojson_trap_rejected"
  }
  const hasOwnDesc = HOST_OBJ_GET_OWN_PROP_DESC(proto, "hasOwnProperty")
  if (!hasOwnDesc || typeof hasOwnDesc.value !== "function") {
    return "non_plain_prototype_rejected"
  }
  const protoFrozen = HOST_OBJ_IS_FROZEN(proto)
  for (const [key, desc] of Object.entries(protoDescs)) {
    if (!STANDARD_OBJECT_PROTO_KEYS.has(key)) {
      if (typeof desc.get === "function" || typeof desc.set === "function") {
        return "getter_setter_toctou"
      }
      return "non_plain_prototype_rejected"
    }
    if (key === "__proto__") {
      continue
    }
    if (typeof desc.get === "function" || typeof desc.set === "function") {
      if (
        !(OVERRIDE_MISTAKE_OBJECT_KEYS.has(key) && desc.configurable === false && protoFrozen)
      ) {
        return "getter_setter_toctou"
      }
    }
  }
  return "valid"
}

function classifyPlainObjectNode(
  node: object
): "valid" | "getter_setter_toctou" | "tojson_trap_rejected" | "non_plain_prototype_rejected" {
  const proto: unknown = HOST_REFLECT_GET_PROTO(node)
  if (proto === null) {
    return "valid"
  }
  if (typeof proto !== "object") {
    return "non_plain_prototype_rejected"
  }
  if (OBJECT_TO_STRING.call(node) !== "[object Object]") {
    return "non_plain_prototype_rejected"
  }
  return classifyRealmObjectPrototype(proto)
}

function classifyArrayNode(
  node: ReadonlyArray<unknown>
): "valid" | "getter_setter_toctou" | "tojson_trap_rejected" | "non_plain_prototype_rejected" {
  const proto: unknown = HOST_REFLECT_GET_PROTO(node)
  if (proto === HOST_ARRAY_PROTO) {
    return "valid"
  }
  if (proto === null || typeof proto !== "object") {
    return "non_plain_prototype_rejected"
  }
  const protoProto: unknown = HOST_REFLECT_GET_PROTO(proto)
  if (protoProto === null || typeof protoProto !== "object") {
    return "non_plain_prototype_rejected"
  }
  const rootVerdict = classifyRealmObjectPrototype(protoProto)
  if (rootVerdict !== "valid") {
    return rootVerdict
  }
  for (const sym of HOST_OBJ_GET_OWN_PROP_SYMBOLS(proto)) {
    const descStr = sym.description ?? ""
    if (!ALLOWED_ARRAY_PROTO_SYMBOL_DESCRIPTIONS.has(descStr)) {
      return "non_plain_prototype_rejected"
    }
  }
  const protoDescs = HOST_OBJ_GET_OWN_PROP_DESCS(proto)
  if (HOST_OBJ_HAS_OWN.call(protoDescs, "toJSON")) {
    return "tojson_trap_rejected"
  }
  const pushDesc = HOST_OBJ_GET_OWN_PROP_DESC(proto, "push")
  const sliceDesc = HOST_OBJ_GET_OWN_PROP_DESC(proto, "slice")
  if (
    !pushDesc ||
    typeof pushDesc.value !== "function" ||
    !sliceDesc ||
    typeof sliceDesc.value !== "function"
  ) {
    return "non_plain_prototype_rejected"
  }
  const protoFrozen = HOST_OBJ_IS_FROZEN(proto)
  for (const [key, desc] of Object.entries(protoDescs)) {
    if (/^\d+$/.test(key)) {
      return typeof desc.get === "function" || typeof desc.set === "function"
        ? "getter_setter_toctou"
        : "non_plain_prototype_rejected"
    }
    if (typeof desc.get === "function" || typeof desc.set === "function") {
      if (
        !(OVERRIDE_MISTAKE_ARRAY_KEYS.has(key) && desc.configurable === false && protoFrozen)
      ) {
        return "getter_setter_toctou"
      }
    }
  }
  return "valid"
}

function inspectPrototypeToJson(
  node: object
): "getter_setter_toctou" | "tojson_trap_rejected" | null {
  let cur: unknown = HOST_REFLECT_GET_PROTO(node)
  let hops = 0
  while (cur !== null && typeof cur === "object" && hops < 16) {
    const desc = HOST_OBJ_GET_OWN_PROP_DESC(cur, "toJSON")
    if (desc) {
      return typeof desc.get === "function" || typeof desc.set === "function"
        ? "getter_setter_toctou"
        : "tojson_trap_rejected"
    }
    cur = HOST_REFLECT_GET_PROTO(cur)
    hops += 1
  }
  return null
}

function inspectHostPayloadRecursive(
  value: unknown,
  pathLabel: string,
  depth: number,
  ancestors: Set<object>,
  meta?: HardeningAttributionMeta
): void {
  if (depth > VM_MAX_PAYLOAD_NESTING_DEPTH) {
    throw new VmHardeningViolationError({
      code: "payload_depth_exceeded",
      ...(meta?.pluginId !== undefined ? { pluginId: meta.pluginId } : {}),
      ...(meta?.hookName !== undefined ? { hookName: meta.hookName } : {}),
      propertyPath: pathLabel,
      message: `Host call payload exceeded maximum nesting depth (${VM_MAX_PAYLOAD_NESTING_DEPTH}) at '${pathLabel}'.`
    })
  }

  if (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return
  }

  if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") {
    if (typeof value === "function" && nodeUtilTypes.isProxy(value)) {
      throw new VmHardeningViolationError({
        code: "proxy_argument_rejected",
        ...(meta?.pluginId !== undefined ? { pluginId: meta.pluginId } : {}),
        ...(meta?.hookName !== undefined ? { hookName: meta.hookName } : {}),
        propertyPath: pathLabel,
        message: `Proxy callable argument rejected at '${pathLabel}' before host validation.`
      })
    }
    throw new VmHardeningViolationError({
      code: "non_plain_prototype_rejected",
      ...(meta?.pluginId !== undefined ? { pluginId: meta.pluginId } : {}),
      ...(meta?.hookName !== undefined ? { hookName: meta.hookName } : {}),
      propertyPath: pathLabel,
      message: `Non-JSON primitive/callable of type '${typeof value}' rejected at '${pathLabel}'.`
    })
  }

  if (typeof value !== "object") {
    return
  }

  if (nodeUtilTypes.isProxy(value)) {
    throw new VmHardeningViolationError({
      code: "proxy_argument_rejected",
      ...(meta?.pluginId !== undefined ? { pluginId: meta.pluginId } : {}),
      ...(meta?.hookName !== undefined ? { hookName: meta.hookName } : {}),
      propertyPath: pathLabel,
      message: `Proxy object rejected at '${pathLabel}' before crossing hostCall boundary.`
    })
  }

  if (ancestors.has(value)) {
    throw new VmHardeningViolationError({
      code: "circular_payload_rejected",
      ...(meta?.pluginId !== undefined ? { pluginId: meta.pluginId } : {}),
      ...(meta?.hookName !== undefined ? { hookName: meta.hookName } : {}),
      propertyPath: pathLabel,
      message: `Circular object reference rejected at '${pathLabel}'.`
    })
  }

  const isArr = HOST_ARRAY_IS_ARRAY(value)
  if (isArr) {
    const arrVerdict = classifyArrayNode(value)
    if (arrVerdict !== "valid") {
      throw new VmHardeningViolationError({
        code: arrVerdict,
        ...(meta?.pluginId !== undefined ? { pluginId: meta.pluginId } : {}),
        ...(meta?.hookName !== undefined ? { hookName: meta.hookName } : {}),
        propertyPath: pathLabel,
        message: `Array with tampered or accessor prototype rejected at '${pathLabel}'.`
      })
    }
  } else {
    const objVerdict = classifyPlainObjectNode(value)
    if (objVerdict !== "valid") {
      const protoToJson =
        objVerdict === "non_plain_prototype_rejected" ? inspectPrototypeToJson(value) : null
      const effectiveCode = protoToJson ?? objVerdict
      throw new VmHardeningViolationError({
        code: effectiveCode,
        ...(meta?.pluginId !== undefined ? { pluginId: meta.pluginId } : {}),
        ...(meta?.hookName !== undefined ? { hookName: meta.hookName } : {}),
        propertyPath: pathLabel,
        message:
          effectiveCode === "tojson_trap_rejected"
            ? `Object with prototype toJSON trap rejected at '${pathLabel}'.`
            : effectiveCode === "getter_setter_toctou"
              ? `Object with prototype getter/setter accessor rejected at '${pathLabel}'.`
              : `Non-plain object prototype rejected at '${pathLabel}'.`
      })
    }
  }

  const ownSymbols = HOST_OBJ_GET_OWN_PROP_SYMBOLS(value)
  if (ownSymbols.length > 0) {
    throw new VmHardeningViolationError({
      code: "non_plain_prototype_rejected",
      ...(meta?.pluginId !== undefined ? { pluginId: meta.pluginId } : {}),
      ...(meta?.hookName !== undefined ? { hookName: meta.hookName } : {}),
      propertyPath: pathLabel,
      message: `Symbol-keyed property rejected on hostCall payload at '${pathLabel}'.`
    })
  }

  const descriptors = HOST_OBJ_GET_OWN_PROP_DESCS(value)
  if (isArr) {
    for (let idx = 0; idx < value.length; idx += 1) {
      if (!HOST_OBJ_HAS_OWN.call(value, idx)) {
        throw new VmHardeningViolationError({
          code: "non_plain_prototype_rejected",
          ...(meta?.pluginId !== undefined ? { pluginId: meta.pluginId } : {}),
          ...(meta?.hookName !== undefined ? { hookName: meta.hookName } : {}),
          propertyPath: `${pathLabel}[${idx}]`,
          message: `Sparse array hole rejected at '${pathLabel}[${idx}]' to prevent prototype index fallback.`
        })
      }
    }
  }

  ancestors.add(value)
  try {
    for (const [key, desc] of Object.entries(descriptors)) {
      if (isArr && key === "length") {
        continue
      }
      const childPath = isArr ? `${pathLabel}[${key}]` : `${pathLabel}.${key}`
      if (typeof desc.get === "function" || typeof desc.set === "function") {
        throw new VmHardeningViolationError({
          code: "getter_setter_toctou",
          ...(meta?.pluginId !== undefined ? { pluginId: meta.pluginId } : {}),
          ...(meta?.hookName !== undefined ? { hookName: meta.hookName } : {}),
          propertyPath: childPath,
          message: `Accessor (getter/setter) property '${childPath}' rejected to prevent TOCTOU mutation.`
        })
      }
      if (key === "toJSON") {
        throw new VmHardeningViolationError({
          code: "tojson_trap_rejected",
          ...(meta?.pluginId !== undefined ? { pluginId: meta.pluginId } : {}),
          ...(meta?.hookName !== undefined ? { hookName: meta.hookName } : {}),
          propertyPath: childPath,
          message: `Custom 'toJSON' property at '${childPath}' rejected to prevent serialization TOCTOU.`
        })
      }
      inspectHostPayloadRecursive(desc.value, childPath, depth + 1, ancestors, meta)
    }
  } finally {
    ancestors.delete(value)
  }
}

export function deepFreezePlain<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    return value
  }
  if (HOST_ARRAY_IS_ARRAY(value)) {
    for (let i = 0; i < value.length; i += 1) {
      deepFreezePlain(value[i])
    }
    return HOST_OBJ_FREEZE(value)
  }
  const rec = value as Record<string, unknown>
  for (const key of Object.keys(rec)) {
    deepFreezePlain(rec[key])
  }
  return HOST_OBJ_FREEZE(value)
}

const POST_APPROVAL_BACKING_MAP = new WeakMap<object, unknown>()

export function unwrapPostApprovalProxy<T>(candidate: T): T {
  if (candidate !== null && typeof candidate === "object" && POST_APPROVAL_BACKING_MAP.has(candidate)) {
    return POST_APPROVAL_BACKING_MAP.get(candidate) as T
  }
  return candidate
}

/**
 * Validates that `payload` contains zero `Proxy` instances, zero `get`/`set` accessors,
 * zero `toJSON` traps, and zero non-plain prototypes (`Object.getOwnPropertyDescriptors`),
 * verifies `roomFor(4096)` stack headroom, `structuredClone`s to sever guest references,
 * and recursively `Object.freeze`s the resulting snapshot before crossing into `PermissionService`.
 */
export function sanitizeAndFreezeHostCallPayload<T>(
  payload: T,
  meta?: HardeningAttributionMeta
): T {
  roomFor(VM_STACK_HEADROOM_FRAMES, meta)
  if (payload === undefined) {
    return undefined as T
  }
  inspectHostPayloadRecursive(payload, "$", 0, new Set<object>(), meta)
  const cloned = structuredClone(payload)
  return deepFreezePlain(cloned)
}

export const sanitizeAndFreezeHostCallPayloadEffect = <T>(
  payload: T,
  meta?: HardeningAttributionMeta
): Effect.Effect<T, VmHardeningViolationError> =>
  Effect.try({
    try: () => sanitizeAndFreezeHostCallPayload(payload, meta),
    catch: (err) =>
      err instanceof VmHardeningViolationError
        ? err
        : new VmHardeningViolationError({
            code: "non_plain_prototype_rejected",
            ...(meta?.pluginId !== undefined ? { pluginId: meta.pluginId } : {}),
            ...(meta?.hookName !== undefined ? { hookName: meta.hookName } : {}),
            message: err instanceof Error ? err.message : String(err)
          })
  })

function collectDiffPaths(
  approved: unknown,
  candidateRaw: unknown,
  currentPath: string,
  out: Array<string>
): void {
  const candidate = unwrapPostApprovalProxy(candidateRaw)
  if (Object.is(approved, candidate)) {
    return
  }
  if (
    approved === null ||
    candidate === null ||
    typeof approved !== "object" ||
    typeof candidate !== "object"
  ) {
    out.push(currentPath || "input")
    return
  }
  if (HOST_ARRAY_IS_ARRAY(approved) || HOST_ARRAY_IS_ARRAY(candidate)) {
    if (!HOST_ARRAY_IS_ARRAY(approved) || !HOST_ARRAY_IS_ARRAY(candidate)) {
      out.push(currentPath || "input")
      return
    }
    const maxLen = Math.max(approved.length, candidate.length)
    for (let i = 0; i < maxLen; i += 1) {
      collectDiffPaths(approved[i], candidate[i], `${currentPath}[${i}]`, out)
    }
    return
  }
  const aRec = approved as Record<string, unknown>
  const cRec = candidate as Record<string, unknown>
  const allKeys = new Set([...Object.keys(aRec), ...Object.keys(cRec)])
  for (const key of allKeys) {
    const nextPath = currentPath ? `${currentPath}.${key}` : key
    if (!(key in aRec) || !(key in cRec)) {
      out.push(nextPath)
      continue
    }
    collectDiffPaths(aRec[key], cRec[key], nextPath, out)
  }
}

export function verifyPostApprovalInputUnchanged(
  approvedSnapshot: unknown,
  postHookInput: unknown,
  meta: { readonly toolName: string; readonly pluginId?: string | undefined }
): void {
  const mutatedFields: Array<string> = []
  collectDiffPaths(approvedSnapshot, postHookInput, "input", mutatedFields)
  if (mutatedFields.length > 0) {
    throw new PostApprovalMutationError({
      ...(meta.pluginId !== undefined ? { pluginId: meta.pluginId } : {}),
      toolName: meta.toolName,
      mutatedFields,
      message: `Tier-2 execute.before hook${meta.pluginId ? ` (${meta.pluginId})` : ""} attempted post-approval mutation of tool '${meta.toolName}' fields: ${mutatedFields.join(", ")}.`
    })
  }
}

function wrapImmutablePostApprovalValue<T>(
  value: T,
  fieldPrefix: string,
  meta: { readonly toolName: string; readonly pluginId?: string | undefined },
  proxyMemo: WeakMap<object, object>
): T {
  if (value === null || typeof value !== "object") {
    return value
  }
  const existing = proxyMemo.get(value as object)
  if (existing !== undefined) {
    return existing as T
  }

  const failMutation = (prop: string | symbol): never => {
    const propName = typeof prop === "symbol" ? String(prop) : prop
    const fullField = fieldPrefix ? `${fieldPrefix}.${propName}` : propName
    throw new PostApprovalMutationError({
      ...(meta.pluginId !== undefined ? { pluginId: meta.pluginId } : {}),
      toolName: meta.toolName,
      mutatedFields: [fullField],
      message: `Post-approval mutation of '${fullField}' on tool '${meta.toolName}' is forbidden.`
    })
  }

  const childPrefixFor = (prop: string | symbol): string => {
    const p = typeof prop === "symbol" ? String(prop) : prop
    return fieldPrefix ? `${fieldPrefix}.${p}` : p
  }

  const proxy = new Proxy(value as object, {
    get(target, prop) {
      const child: unknown = HOST_REFLECT_GET(target, prop, target)
      if (child !== null && typeof child === "object") {
        return wrapImmutablePostApprovalValue(child, childPrefixFor(prop), meta, proxyMemo)
      }
      return child
    },
    getOwnPropertyDescriptor(target, prop) {
      const desc = HOST_OBJ_GET_OWN_PROP_DESC(target, prop)
      if (!desc) {
        return undefined
      }
      if ("value" in desc && desc.value !== null && typeof desc.value === "object") {
        return {
          ...desc,
          value: wrapImmutablePostApprovalValue(desc.value, childPrefixFor(prop), meta, proxyMemo)
        }
      }
      return desc
    },
    set(_target, prop) {
      return failMutation(prop)
    },
    defineProperty(_target, prop) {
      return failMutation(prop)
    },
    deleteProperty(_target, prop) {
      return failMutation(prop)
    },
    setPrototypeOf() {
      return failMutation("__proto__")
    },
    preventExtensions() {
      return failMutation("__extensible__")
    }
  })

  proxyMemo.set(value as object, proxy)
  POST_APPROVAL_BACKING_MAP.set(proxy, value)
  return proxy as T
}

/**
 * Produces a deep-cloned, post-approval immutable view of a `ToolBeforeEvent` (`deepseek-harness`
 * post-approval log immutability). Keeps the internal backing clone extensible so Proxy `[[Get]]`
 * and `[[GetOwnProperty]]` invariants hold on nested reads while trapping all direct and
 * `Object.getOwnPropertyDescriptor` mutations with `PostApprovalMutationError`.
 */
export function createPostApprovalImmutableToolEvent<
  T extends { readonly tool: string; readonly input: unknown }
>(
  event: T,
  meta?: { readonly pluginId?: string | undefined }
): { readonly guardedEvent: T; readonly approvedInputSnapshot: unknown } {
  const approvedInputSnapshot = deepFreezePlain(
    event.input === undefined ? undefined : structuredClone(event.input)
  )
  const unfrozenBackingInput =
    event.input === undefined ? undefined : structuredClone(event.input)
  const toolMeta = {
    toolName: event.tool,
    ...(meta?.pluginId !== undefined ? { pluginId: meta.pluginId } : {})
  }
  const proxyMemo = new WeakMap<object, object>()
  const unfrozenEventClone: T = {
    ...event,
    input: unfrozenBackingInput
  }
  const guardedEvent = wrapImmutablePostApprovalValue(unfrozenEventClone, "", toolMeta, proxyMemo)
  if (
    unfrozenBackingInput !== null &&
    unfrozenBackingInput !== undefined &&
    typeof unfrozenBackingInput === "object"
  ) {
    const guardedInput = guardedEvent.input
    if (guardedInput !== null && typeof guardedInput === "object") {
      POST_APPROVAL_BACKING_MAP.set(guardedInput as object, unfrozenBackingInput)
    }
  }
  return { guardedEvent, approvedInputSnapshot }
}

export interface VmCompartmentHardeningOptions {
  readonly maxProxyDepth?: number | undefined
  readonly maxBindDepth?: number | undefined
  readonly stackHeadroomFrames?: number | undefined
}

export interface VmHardenedCompartmentHandles {
  readonly rejectDynamicImport: () => Promise<never>
  readonly makeGuestError: (kind: string, message: string) => Error
}

/**
 * Generates the self-contained compartment hardening bootstrap script executed inside every
 * isolated `node:vm` context (`modWorkerEntry.ts` & compartment fallback):
 *   1. Captures all intrinsics lexically before any guest code executes;
 *   2. Strips ambient OS/network/timer/WASM/SAB globals;
 *   3. Wraps `Function.prototype.bind` & `Proxy` / `Proxy.revocable` (`<= 4,096` depth);
 *   4. Installs TC39 override-mistake safe setters across core & Error subclass prototypes, freezes
 *      all intrinsics, and locks core constructors non-writable/non-configurable on `globalThis`;
 *   5. Returns `{ rejectDynamicImport, makeGuestError }` closures bound strictly to the guest realm.
 */
/**
 * Rewrites dynamic `import(...)` call expressions into `__oaBlockedDynamicImport(...)` with 1:1
 * line preservation while leaving string/template literals, comments, `obj.import(...)` member calls,
 * and `{ import(x) {} }` method definitions untouched (`C4` #1a — prevents Node.js C++ V8 from
 * throwing an outer-realm `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG` `TypeError` when
 * `--experimental-vm-modules` is not set on the host process).
 */
export function rewriteDynamicImportExpressions(source: string): string {
  const len = source.length
  if (!source.includes("import")) {
    return source
  }

  const skipWsAndComments = (start: number): number => {
    let p = start
    while (p < len) {
      const ch = source[p]!
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
        p += 1
        continue
      }
      if (ch === "/" && source[p + 1] === "/") {
        p += 2
        while (p < len && source[p] !== "\n") p += 1
        continue
      }
      if (ch === "/" && source[p + 1] === "*") {
        p += 2
        while (p < len && !(source[p] === "*" && source[p + 1] === "/")) p += 1
        p = Math.min(len, p + 2)
        continue
      }
      break
    }
    return p
  }

  const isMethodDefinitionParen = (openParen: number): boolean => {
    let p = openParen + 1
    let depth = 1
    while (p < len && depth > 0) {
      const ch = source[p]!
      if (ch === "'" || ch === '"' || ch === "`") {
        const q = ch
        p += 1
        while (p < len && source[p] !== q) {
          if (source[p] === "\\") p += 1
          p += 1
        }
        p += 1
        continue
      }
      if (ch === "/" && source[p + 1] === "/") {
        p += 2
        while (p < len && source[p] !== "\n") p += 1
        continue
      }
      if (ch === "/" && source[p + 1] === "*") {
        p += 2
        while (p < len && !(source[p] === "*" && source[p + 1] === "/")) p += 1
        p += 2
        continue
      }
      if (ch === "(") depth += 1
      else if (ch === ")") depth -= 1
      p += 1
    }
    if (depth !== 0) return false
    const afterClose = skipWsAndComments(p)
    return source[afterClose] === "{"
  }

  const isIdentChar = (ch: string | undefined): boolean =>
    ch !== undefined && /[A-Za-z0-9_$]/.test(ch)

  let out = ""
  let i = 0
  let lastSigChar = ""
  let braceDepth = 0
  const templateReturnBraceDepths: Array<number> = []
  let inTemplateText = false

  while (i < len) {
    if (inTemplateText) {
      const ch = source[i]!
      if (ch === "\\") {
        out += source.slice(i, i + 2)
        i += 2
        continue
      }
      if (ch === "`") {
        out += ch
        i += 1
        inTemplateText = false
        lastSigChar = "`"
        continue
      }
      if (ch === "$" && source[i + 1] === "{") {
        out += "${"
        i += 2
        templateReturnBraceDepths.push(braceDepth)
        inTemplateText = false
        lastSigChar = "{"
        continue
      }
      out += ch
      i += 1
      continue
    }

    const ch = source[i]!
    if (ch === "'" || ch === '"') {
      const quote = ch
      let end = i + 1
      while (end < len && source[end] !== quote) {
        if (source[end] === "\\") end += 1
        end += 1
      }
      end = Math.min(len, end + 1)
      out += source.slice(i, end)
      i = end
      lastSigChar = quote
      continue
    }
    if (ch === "`") {
      out += ch
      i += 1
      inTemplateText = true
      continue
    }
    if (ch === "/" && source[i + 1] === "/") {
      let end = i + 2
      while (end < len && source[end] !== "\n") end += 1
      out += source.slice(i, end)
      i = end
      continue
    }
    if (ch === "/" && source[i + 1] === "*") {
      let end = i + 2
      while (end < len && !(source[end] === "*" && source[end + 1] === "/")) end += 1
      end = Math.min(len, end + 2)
      out += source.slice(i, end)
      i = end
      continue
    }
    if (ch === "{") {
      braceDepth += 1
      out += ch
      i += 1
      lastSigChar = ch
      continue
    }
    if (ch === "}") {
      if (
        templateReturnBraceDepths.length > 0 &&
        templateReturnBraceDepths[templateReturnBraceDepths.length - 1] === braceDepth
      ) {
        templateReturnBraceDepths.pop()
        out += ch
        i += 1
        inTemplateText = true
        continue
      }
      braceDepth = Math.max(0, braceDepth - 1)
      out += ch
      i += 1
      lastSigChar = ch
      continue
    }

    if (
      ch === "i" &&
      source.startsWith("import", i) &&
      !isIdentChar(source[i - 1]) &&
      !isIdentChar(source[i + 6]) &&
      lastSigChar !== "."
    ) {
      const afterKeyword = skipWsAndComments(i + 6)
      if (source[afterKeyword] === "(" && !isMethodDefinitionParen(afterKeyword)) {
        out += "__oaBlockedDynamicImport"
        i += 6
        lastSigChar = "t"
        continue
      }
    }

    out += ch
    if (ch !== " " && ch !== "\t" && ch !== "\r" && ch !== "\n") {
      lastSigChar = ch
    }
    i += 1
  }

  return out
}

export function buildVmCompartmentHardeningBootstrapSource(
  options?: VmCompartmentHardeningOptions
): string {
  const maxProxyDepth = Math.max(1, Math.floor(options?.maxProxyDepth ?? VM_MAX_PROXY_CHAIN_DEPTH))
  const maxBindDepth = Math.max(1, Math.floor(options?.maxBindDepth ?? VM_MAX_BIND_CHAIN_DEPTH))
  const stackFrames = Math.max(
    64,
    Math.floor(options?.stackHeadroomFrames ?? VM_STACK_HEADROOM_FRAMES)
  )

  return `(function() {
  "use strict";
  const MAX_PROXY_DEPTH = ${maxProxyDepth};
  const MAX_BIND_DEPTH = ${maxBindDepth};
  const DEFAULT_STACK_FRAMES = ${stackFrames};

  // 0. Capture ALL realm intrinsics lexically before any guest code can run.
  const OrigObject = Object;
  const OrigObjectProto = Object.prototype;
  const objDefineProperty = Object.defineProperty;
  const objGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
  const objGetOwnPropertyDescriptors = Object.getOwnPropertyDescriptors;
  const objGetOwnPropertySymbols = Object.getOwnPropertySymbols;
  const objGetPrototypeOf = Object.getPrototypeOf;
  const objKeys = Object.keys;
  const objIsFrozen = Object.isFrozen;
  const objIsExtensible = Object.isExtensible;
  const objFreeze = Object.freeze;
  const objHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
  const objToString = Function.prototype.call.bind(Object.prototype.toString);

  const OrigArray = Array;
  const OrigArrayProto = Array.prototype;
  const isArray = Array.isArray;

  const OrigFunction = Function;
  const OrigFunctionProto = Function.prototype;
  const OrigBind = Function.prototype.bind;

  const OrigReflect = Reflect;
  const reflectApply = Reflect.apply;
  const reflectGet = Reflect.get;
  const reflectGetPrototypeOf = Reflect.getPrototypeOf;

  const OrigJSON = JSON;
  const jsonParse = JSON.parse;
  const jsonStringify = JSON.stringify;

  const OrigPromise = Promise;
  const OrigPromiseProto = Promise.prototype;
  const promiseReject = Promise.reject.bind(Promise);

  const ErrorCtor = Error;
  const TypeErrorCtor = TypeError;
  const RangeErrorCtor = RangeError;
  const SyntaxErrorCtor = SyntaxError;
  const ReferenceErrorCtor = ReferenceError;
  const URIErrorCtor = URIError;
  const EvalErrorCtor = EvalError;
  const StringFn = String;
  const NumberCtor = Number;
  const BooleanCtor = Boolean;
  const SymbolFn = Symbol;
  const RegExpCtor = RegExp;
  const MapCtor = Map;
  const SetCtor = Set;
  const setAdd = Function.prototype.call.bind(Set.prototype.add);
  const setHas = Function.prototype.call.bind(Set.prototype.has);
  const setDelete = Function.prototype.call.bind(Set.prototype.delete);

  const WeakMapCtor = WeakMap;
  const WeakSetCtor = WeakSet;
  const wmGet = Function.prototype.call.bind(WeakMapCtor.prototype.get);
  const wmSet = Function.prototype.call.bind(WeakMapCtor.prototype.set);
  const wmHas = Function.prototype.call.bind(WeakMapCtor.prototype.has);

  // 1. Strip ambient network, binary-memory, timer, and Node/host globals.
  const STRIPPED_GLOBALS = [
    "process", "Buffer", "require", "module", "exports", "__dirname", "__filename",
    "fs", "child_process", "net", "http", "https", "tls", "dgram", "dns", "worker_threads",
    "fetch", "Headers", "Request", "Response", "FormData", "WebSocket", "EventSource", "XMLHttpRequest",
    "SharedArrayBuffer", "Atomics", "WebAssembly",
    "setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate"
  ];
  for (let i = 0; i < STRIPPED_GLOBALS.length; i++) {
    const key = STRIPPED_GLOBALS[i];
    try {
      delete globalThis[key];
    } catch (_) {}
    try {
      objDefineProperty(globalThis, key, {
        value: undefined,
        writable: false,
        configurable: false,
        enumerable: false
      });
    } catch (_) {}
  }

  // 2. Cap Function.prototype.bind chain length <= MAX_BIND_DEPTH (using captured reflectApply + OrigBind).
  const bindDepths = new WeakMapCtor();

  objDefineProperty(OrigFunctionProto, "bind", {
    value: function hardenedBind(thisArg, ...boundArgs) {
      if (typeof this !== "function") {
        throw new TypeErrorCtor("Function.prototype.bind called on non-callable");
      }
      const prevDepth = wmGet(bindDepths, this) || 0;
      const nextDepth = prevDepth + 1;
      if (nextDepth > MAX_BIND_DEPTH) {
        const err = new RangeErrorCtor("Function.prototype.bind chain depth exceeded maximum limit of " + MAX_BIND_DEPTH);
        err.code = "bind_chain_depth_exceeded";
        throw err;
      }
      const boundFn = reflectApply(OrigBind, this, [thisArg, ...boundArgs]);
      wmSet(bindDepths, boundFn, nextDepth);
      return boundFn;
    },
    writable: false,
    configurable: false,
    enumerable: false
  });

  // 3. Cap Proxy & Proxy.revocable chain depth <= MAX_PROXY_DEPTH and track all guest Proxies.
  const OrigProxy = Proxy;
  const OrigProxyRevocable = Proxy.revocable;
  const proxyDepths = new WeakMapCtor();

  function computeNextProxyDepth(target, handler) {
    if ((typeof target !== "object" || target === null) && typeof target !== "function") {
      throw new TypeErrorCtor("Cannot create proxy with a non-object as target or handler");
    }
    if (typeof handler !== "object" || handler === null) {
      throw new TypeErrorCtor("Cannot create proxy with a non-object as target or handler");
    }
    const targetDepth = wmGet(proxyDepths, target) || 0;
    const handlerDepth = wmGet(proxyDepths, handler) || 0;
    const nextDepth = (targetDepth > handlerDepth ? targetDepth : handlerDepth) + 1;
    if (nextDepth > MAX_PROXY_DEPTH) {
      const err = new RangeErrorCtor("Proxy chain depth exceeded maximum limit of " + MAX_PROXY_DEPTH);
      err.code = "proxy_chain_depth_exceeded";
      throw err;
    }
    return nextDepth;
  }

  function HardenedProxy(target, handler) {
    if (!new.target) {
      throw new TypeErrorCtor("Constructor Proxy requires 'new'");
    }
    const nextDepth = computeNextProxyDepth(target, handler);
    const instance = new OrigProxy(target, handler);
    wmSet(proxyDepths, instance, nextDepth);
    return instance;
  }

  objDefineProperty(HardenedProxy, "revocable", {
    value: function hardenedRevocable(target, handler) {
      const nextDepth = computeNextProxyDepth(target, handler);
      const rev = OrigProxyRevocable(target, handler);
      wmSet(proxyDepths, rev.proxy, nextDepth);
      return rev;
    },
    writable: false,
    configurable: false,
    enumerable: false
  });
  objFreeze(HardenedProxy);

  // 4. Install TC39 override-mistake safe setters on intrinsic prototypes BEFORE freezing them.
  function enableOverrideMistakeSetter(proto, propName) {
    const desc = objGetOwnPropertyDescriptor(proto, propName);
    if (!desc || !("value" in desc) || !desc.configurable) {
      return;
    }
    const originalValue = desc.value;
    objDefineProperty(proto, propName, {
      get: function overrideGetter() {
        return originalValue;
      },
      set: function overrideSetter(nextValue) {
        if (this === proto || this === null || this === undefined || (typeof this !== "object" && typeof this !== "function")) {
          throw new TypeErrorCtor("Cannot assign to frozen intrinsic prototype property '" + StringFn(propName) + "'");
        }
        const ownDesc = objGetOwnPropertyDescriptor(this, propName);
        if (ownDesc) {
          if (!ownDesc.writable) {
            throw new TypeErrorCtor("Cannot assign to read only property '" + StringFn(propName) + "'");
          }
          objDefineProperty(this, propName, {
            value: nextValue,
            writable: ownDesc.writable,
            enumerable: ownDesc.enumerable,
            configurable: ownDesc.configurable
          });
          return;
        }
        if (objIsFrozen(this) || !objIsExtensible(this)) {
          throw new TypeErrorCtor("Cannot add property '" + StringFn(propName) + "', object is not extensible");
        }
        objDefineProperty(this, propName, {
          value: nextValue,
          writable: true,
          enumerable: true,
          configurable: true
        });
      },
      enumerable: BooleanCtor(desc.enumerable),
      configurable: false
    });
  }

  const ERROR_SUBCLASS_PROPS = ["name", "message", "toString", "constructor"];
  const OVERRIDE_TARGETS = [
    [OrigObjectProto, ["toString", "valueOf", "constructor", "toLocaleString"]],
    [OrigArrayProto, ["toString", "toLocaleString", "constructor"]],
    [OrigFunctionProto, ["toString", "constructor", "name"]],
    [ErrorCtor.prototype, ERROR_SUBCLASS_PROPS],
    [TypeErrorCtor.prototype, ERROR_SUBCLASS_PROPS],
    [RangeErrorCtor.prototype, ERROR_SUBCLASS_PROPS],
    [SyntaxErrorCtor.prototype, ERROR_SUBCLASS_PROPS],
    [ReferenceErrorCtor.prototype, ERROR_SUBCLASS_PROPS],
    [URIErrorCtor.prototype, ERROR_SUBCLASS_PROPS],
    [EvalErrorCtor.prototype, ERROR_SUBCLASS_PROPS],
    [OrigPromiseProto, ["constructor"]]
  ];
  for (let i = 0; i < OVERRIDE_TARGETS.length; i++) {
    const proto = OVERRIDE_TARGETS[i][0];
    const props = OVERRIDE_TARGETS[i][1];
    for (let j = 0; j < props.length; j++) {
      enableOverrideMistakeSetter(proto, props[j]);
    }
  }

  const INTRINSICS_TO_FREEZE = [
    OrigObject, OrigObjectProto,
    OrigArray, OrigArrayProto,
    OrigFunction, OrigFunctionProto,
    OrigPromise, OrigPromiseProto,
    StringFn, StringFn.prototype,
    NumberCtor, NumberCtor.prototype,
    BooleanCtor, BooleanCtor.prototype,
    RegExpCtor, RegExpCtor.prototype,
    ErrorCtor, ErrorCtor.prototype,
    TypeErrorCtor, TypeErrorCtor.prototype,
    RangeErrorCtor, RangeErrorCtor.prototype,
    SyntaxErrorCtor, SyntaxErrorCtor.prototype,
    ReferenceErrorCtor, ReferenceErrorCtor.prototype,
    URIErrorCtor, URIErrorCtor.prototype,
    EvalErrorCtor, EvalErrorCtor.prototype,
    MapCtor, MapCtor.prototype,
    SetCtor, SetCtor.prototype,
    WeakMapCtor, WeakMapCtor.prototype,
    WeakSetCtor, WeakSetCtor.prototype,
    OrigJSON, Math, OrigReflect
  ];
  for (let i = 0; i < INTRINSICS_TO_FREEZE.length; i++) {
    try {
      objFreeze(INTRINSICS_TO_FREEZE[i]);
    } catch (_) {}
  }

  // Lock core intrinsic globals non-writable & non-configurable on globalThis.
  const LOCKED_GLOBAL_ENTRIES = [
    ["Object", OrigObject],
    ["Array", OrigArray],
    ["Function", OrigFunction],
    ["Promise", OrigPromise],
    ["Reflect", OrigReflect],
    ["JSON", OrigJSON],
    ["Proxy", HardenedProxy],
    ["Error", ErrorCtor],
    ["TypeError", TypeErrorCtor],
    ["RangeError", RangeErrorCtor],
    ["SyntaxError", SyntaxErrorCtor],
    ["ReferenceError", ReferenceErrorCtor],
    ["URIError", URIErrorCtor],
    ["EvalError", EvalErrorCtor],
    ["String", StringFn],
    ["Number", NumberCtor],
    ["Boolean", BooleanCtor],
    ["Symbol", SymbolFn],
    ["RegExp", RegExpCtor],
    ["Map", MapCtor],
    ["Set", SetCtor],
    ["WeakMap", WeakMapCtor],
    ["WeakSet", WeakSetCtor],
    ["Math", Math]
  ];
  for (let i = 0; i < LOCKED_GLOBAL_ENTRIES.length; i++) {
    const k = LOCKED_GLOBAL_ENTRIES[i][0];
    const v = LOCKED_GLOBAL_ENTRIES[i][1];
    try {
      objDefineProperty(globalThis, k, {
        get: function lockedGlobalGetter() {
          return v;
        },
        set: function lockedGlobalSetter() {
          throw new TypeErrorCtor("Cannot assign to read only property '" + k + "' of object '[object global]'");
        },
        configurable: false,
        enumerable: false
      });
    } catch (_) {}
  }

  // 5. Stack headroom probe & guest-side plain payload inspector (using ONLY captured intrinsics).
  function probeFrames(n) {
    if (n <= 0) return 0;
    return (probeFrames(n - 1) + 1) | 0;
  }

  function roomForGuest(frames) {
    const target = typeof frames === "number" && frames > 0 ? (frames | 0) : DEFAULT_STACK_FRAMES;
    try {
      if (probeFrames(target) < target) {
        throw new RangeErrorCtor("Stack headroom probe mismatch");
      }
    } catch (_) {
      const err = new RangeErrorCtor("Stack recursion headroom exhausted before hostCall (roomFor(" + target + "))");
      err.code = "stack_headroom_exhausted";
      throw err;
    }
  }

  function assertPlainPayload(val, pathLabel, depth, seen) {
    if (depth > 64) {
      const err = new TypeErrorCtor("Host call payload exceeded maximum nesting depth at " + pathLabel);
      err.code = "payload_depth_exceeded";
      throw err;
    }
    if (val === null || val === undefined || typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
      return;
    }
    if (typeof val === "function" || typeof val === "symbol" || typeof val === "bigint") {
      if (typeof val === "function" && wmHas(proxyDepths, val)) {
        const err = new TypeErrorCtor("Proxy argument rejected at " + pathLabel);
        err.code = "proxy_argument_rejected";
        throw err;
      }
      const err = new TypeErrorCtor("Non-plain value of type " + typeof val + " rejected at " + pathLabel);
      err.code = "non_plain_prototype_rejected";
      throw err;
    }
    if (typeof val !== "object") return;
    if (wmHas(proxyDepths, val)) {
      const err = new TypeErrorCtor("Proxy object rejected at " + pathLabel + " before crossing hostCall");
      err.code = "proxy_argument_rejected";
      throw err;
    }
    if (setHas(seen, val)) {
      const err = new TypeErrorCtor("Circular reference rejected at " + pathLabel);
      err.code = "circular_payload_rejected";
      throw err;
    }
    const arr = isArray(val);
    const proto = reflectGetPrototypeOf(val);
    if (arr) {
      if (proto !== OrigArrayProto) {
        const err = new TypeErrorCtor("Array with non-intrinsic prototype rejected at " + pathLabel);
        err.code = "non_plain_prototype_rejected";
        throw err;
      }
      for (let idx = 0; idx < val.length; idx++) {
        if (!objHasOwn(val, idx)) {
          const err = new TypeErrorCtor("Sparse array hole rejected at " + pathLabel + "[" + idx + "]");
          err.code = "non_plain_prototype_rejected";
          throw err;
        }
      }
    } else if (proto !== null && (proto !== OrigObjectProto || objToString(val) !== "[object Object]")) {
      let curProto = proto;
      let protoToJsonKind = "";
      let hops = 0;
      while (curProto !== null && typeof curProto === "object" && hops < 16) {
        const tjDesc = objGetOwnPropertyDescriptor(curProto, "toJSON");
        if (tjDesc) {
          protoToJsonKind = (typeof tjDesc.get === "function" || typeof tjDesc.set === "function")
            ? "getter_setter_toctou"
            : "tojson_trap_rejected";
          break;
        }
        curProto = reflectGetPrototypeOf(curProto);
        hops += 1;
      }
      const effectiveKind = protoToJsonKind || "non_plain_prototype_rejected";
      const err = new TypeErrorCtor(
        effectiveKind === "tojson_trap_rejected"
          ? "Object with prototype toJSON trap rejected at " + pathLabel
          : effectiveKind === "getter_setter_toctou"
            ? "Accessor (getter/setter) prototype trap rejected at " + pathLabel
            : "Non-plain object prototype rejected at " + pathLabel
      );
      err.code = effectiveKind;
      throw err;
    }
    if (objGetOwnPropertySymbols(val).length > 0) {
      const err = new TypeErrorCtor("Symbol-keyed property rejected at " + pathLabel);
      err.code = "non_plain_prototype_rejected";
      throw err;
    }
    const descs = objGetOwnPropertyDescriptors(val);
    const keys = objKeys(descs);
    setAdd(seen, val);
    try {
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (arr && k === "length") continue;
        const d = descs[k];
        const childPath = arr ? (pathLabel + "[" + k + "]") : (pathLabel + "." + k);
        if (typeof d.get === "function" || typeof d.set === "function") {
          const err = new TypeErrorCtor("Accessor (getter/setter) property rejected at " + childPath);
          err.code = "getter_setter_toctou";
          throw err;
        }
        if (k === "toJSON") {
          const err = new TypeErrorCtor("Custom toJSON property rejected at " + childPath);
          err.code = "tojson_trap_rejected";
          throw err;
        }
        assertPlainPayload(d.value, childPath, depth + 1, seen);
      }
    } finally {
      setDelete(seen, val);
    }
  }

  objDefineProperty(globalThis, "__oaRoomFor", {
    value: roomForGuest,
    writable: false,
    configurable: false,
    enumerable: false
  });

  objDefineProperty(globalThis, "__oaAssertPlainGuestPayload", {
    value: function(payload) {
      roomForGuest(DEFAULT_STACK_FRAMES);
      if (payload === undefined) return undefined;
      assertPlainPayload(payload, "$", 0, new SetCtor());
      return jsonParse(jsonStringify(payload));
    },
    writable: false,
    configurable: false,
    enumerable: false
  });

  function makeGuestError(kind, msg) {
    const e = new ErrorCtor(StringFn(msg));
    e.name = StringFn(kind || "SandboxError");
    return e;
  }

  function rejectDynamicImportFn() {
    return promiseReject(makeGuestError("EvalError", "Dynamic import() is disabled in hardened sandbox."));
  }

  objDefineProperty(globalThis, "__oaBlockedDynamicImport", {
    value: rejectDynamicImportFn,
    writable: false,
    configurable: false,
    enumerable: false
  });

  return objFreeze({
    rejectDynamicImport: rejectDynamicImportFn,
    makeGuestError
  });
})();`
}
