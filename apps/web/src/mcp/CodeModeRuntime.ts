import { Effect } from "effect"
import {
  CodeModeError,
  FORBIDDEN_IDENTIFIERS,
  FORBIDDEN_PROPS,
  makeDiagError,
  tokenize,
  type CodeModeRunOptions,
  type CodeModeRunResult,
  type SourceLocation
} from "./CodeModeTokenizer.ts"
import { Parser, type Expr, type Pattern, type Stmt } from "./CodeModeParser.ts"
export {
  CodeModeError,
  type CodeModeDiagnostic,
  type CodeModeDiagnosticKind,
  type CodeModeRunFailure,
  type CodeModeRunOptions,
  type CodeModeRunResult,
  type CodeModeRunSuccess,
  type CodeModeToolDispatcher,
  type CodeModeToolDispatchOutcome,
  type SourceLocation
} from "./CodeModeTokenizer.ts"
// ---- Runtime Values & Scope ----

const TOOL_REF_TAG = Symbol("openagents.codemode.ToolRef")
const USER_FN_TAG = Symbol("openagents.codemode.UserFn")
const HOST_FN_TAG = Symbol("openagents.codemode.HostFn")
const SCRIPT_PROMISE_TAG = Symbol("openagents.codemode.ScriptPromise")

interface ToolRefValue {
  readonly [TOOL_REF_TAG]: true
  readonly segments: ReadonlyArray<string>
}

interface UserFnValue {
  readonly [USER_FN_TAG]: true
  readonly name?: string | undefined
  readonly async: boolean
  readonly params: ReadonlyArray<Pattern>
  readonly restParam?: Pattern | undefined
  readonly body: ReadonlyArray<Stmt> | Expr
  readonly closure: EnvScope
}

type HostFnEffect = (
  thisArg: unknown,
  args: ReadonlyArray<unknown>,
  loc: SourceLocation
) => Effect.Effect<unknown, CodeModeError>

interface HostFnValue {
  readonly [HOST_FN_TAG]: true
  readonly name: string
  readonly invoke: HostFnEffect
}

interface ScriptPromiseValue {
  readonly [SCRIPT_PROMISE_TAG]: true
  readonly effect: Effect.Effect<unknown, CodeModeError>
}

const isToolRef = (v: unknown): v is ToolRefValue =>
  typeof v === "object" && v !== null && TOOL_REF_TAG in v

const isUserFn = (v: unknown): v is UserFnValue =>
  typeof v === "object" && v !== null && USER_FN_TAG in v

const isHostFn = (v: unknown): v is HostFnValue =>
  typeof v === "object" && v !== null && HOST_FN_TAG in v

const isScriptPromise = (v: unknown): v is ScriptPromiseValue =>
  typeof v === "object" && v !== null && SCRIPT_PROMISE_TAG in v

const makeHostFn = (name: string, invoke: HostFnEffect): HostFnValue => ({
  [HOST_FN_TAG]: true,
  name,
  invoke
})

const makeToolRef = (segments: ReadonlyArray<string>): ToolRefValue => ({
  [TOOL_REF_TAG]: true,
  segments
})

const makeScriptPromise = (effect: Effect.Effect<unknown, CodeModeError>): ScriptPromiseValue => ({
  [SCRIPT_PROMISE_TAG]: true,
  effect
})

interface Binding {
  value: unknown
  readonly mutable: boolean
}

class EnvScope {
  readonly bindings = new Map<string, Binding>()
  readonly parent: EnvScope | null

  constructor(parent: EnvScope | null) {
    this.parent = parent
  }

  define(name: string, value: unknown, mutable: boolean): void {
    this.bindings.set(name, { value, mutable })
  }

  lookup(name: string, loc: SourceLocation): unknown {
    if (FORBIDDEN_IDENTIFIERS.has(name)) {
      throw makeDiagError(
        "SandboxDenied",
        "sandbox_denied",
        `Access to '${name}' is forbidden in Code-Mode sandbox`,
        loc
      )
    }
    let cur: EnvScope | null = this
    while (cur) {
      const b = cur.bindings.get(name)
      if (b !== undefined) return b.value
      cur = cur.parent
    }
    throw makeDiagError("ExecutionFailure", "execution_error", `ReferenceError: '${name}' is not defined`, loc)
  }

  has(name: string): boolean {
    let cur: EnvScope | null = this
    while (cur) {
      if (cur.bindings.has(name)) return true
      cur = cur.parent
    }
    return false
  }

  assign(name: string, value: unknown, loc: SourceLocation): unknown {
    if (FORBIDDEN_IDENTIFIERS.has(name)) {
      throw makeDiagError(
        "SandboxDenied",
        "sandbox_denied",
        `Assignment to '${name}' is forbidden in Code-Mode sandbox`,
        loc
      )
    }
    let cur: EnvScope | null = this
    while (cur) {
      const b = cur.bindings.get(name)
      if (b !== undefined) {
        if (!b.mutable) {
          throw makeDiagError(
            "ExecutionFailure",
            "execution_error",
            `TypeError: Assignment to constant variable '${name}'`,
            loc
          )
        }
        b.value = value
        return value
      }
      cur = cur.parent
    }
    throw makeDiagError("ExecutionFailure", "execution_error", `ReferenceError: '${name}' is not defined`, loc)
  }
}

type ControlSignal =
  | { readonly kind: "normal"; readonly value: unknown }
  | { readonly kind: "return"; readonly value: unknown }
  | { readonly kind: "break" }
  | { readonly kind: "continue" }
  | { readonly kind: "throw"; readonly value: unknown }

const formatSafeLog = (value: unknown): string => {
  if (typeof value === "string") return value
  if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean") {
    return String(value)
  }
  try {
    return JSON.stringify(value)
  } catch {
    return "[unserializable]"
  }
}

const assertSafeProp = (prop: string, loc: SourceLocation): void => {
  if (FORBIDDEN_PROPS.has(prop)) {
    throw makeDiagError(
      "SandboxDenied",
      "sandbox_denied",
      `Property access to '${prop}' is forbidden in Code-Mode sandbox`,
      loc
    )
  }
}

// ---- Effect-Native Evaluator ----

export const runCodeModeProgram = (
  options: CodeModeRunOptions
): Effect.Effect<CodeModeRunResult> =>
  Effect.gen(function*() {
    const maxSteps = Math.max(100, options.maxSteps ?? 50_000)
    const maxDepth = Math.max(8, options.maxDepth ?? 64)
    const maxLogLines = Math.max(1, options.maxLogLines ?? 100)
    const maxLogChars = Math.max(256, options.maxLogChars ?? 16_384)
    const logs: Array<string> = []
    let logChars = 0
    let steps = 0
    let depth = 0

    let ast: ReadonlyArray<Stmt>
    try {
      const tokens = tokenize(options.code)
      ast = new Parser(tokens).parseProgram()
    } catch (err) {
      const diag =
        err instanceof CodeModeError
          ? err.diagnostic
          : {
              kind: "ParseError" as const,
              code: "parse_error",
              message: err instanceof Error ? err.message : String(err)
            }
      return { ok: false, diagnostic: diag, logs, steps }
    }

    const tick = (loc: SourceLocation): Effect.Effect<void, CodeModeError> =>
      Effect.suspend(() => {
        steps += 1
        if (steps > maxSteps) {
          return Effect.fail(
            makeDiagError(
              "StepLimitExceeded",
              "budget_exceeded",
              `BudgetExceeded: execution exceeded ${maxSteps} evaluation steps`,
              loc
            )
          )
        }
        return Effect.void
      })

    const unwrapPromise = (val: unknown): Effect.Effect<unknown, CodeModeError> => {
      if (isScriptPromise(val)) return val.effect
      return Effect.succeed(val)
    }

    const callValue = (
      fn: unknown,
      thisArg: unknown,
      args: ReadonlyArray<unknown>,
      loc: SourceLocation
    ): Effect.Effect<unknown, CodeModeError> =>
      Effect.gen(function*() {
        yield* tick(loc)
        if (isToolRef(fn)) {
          if (fn.segments.length === 0) {
            return yield* Effect.fail(
              makeDiagError(
                "UnknownTool",
                "unknown_tool",
                "Specify a tool path such as tools.openagents.projects.list({})",
                loc
              )
            )
          }
          const path = fn.segments.join(".")
          const input = args[0] ?? {}
          const dispatchEffect: Effect.Effect<unknown, CodeModeError> = Effect.gen(function*() {
            const outcome = yield* options.dispatchTool(path, input, loc)
            if (!outcome.ok) {
              const errInfo = outcome.error
              return yield* Effect.fail(
                makeDiagError(
                  errInfo?.kind ?? "ToolFailure",
                  errInfo?.code ?? "tool_error",
                  errInfo?.message ?? `Tool '${path}' failed`,
                  loc,
                  errInfo?.suggestions
                )
              )
            }
            return outcome.value
          })
          return makeScriptPromise(dispatchEffect)
        }

        if (isHostFn(fn)) {
          return yield* fn.invoke(thisArg, args, loc)
        }

        if (isUserFn(fn)) {
          if (depth >= maxDepth) {
            return yield* Effect.fail(
              makeDiagError("ExecutionFailure", "budget_exceeded", `Maximum call depth (${maxDepth}) exceeded`, loc)
            )
          }
          const runFn = Effect.gen(function*() {
            depth += 1
            try {
              const fnScope = new EnvScope(fn.closure)
              if (fn.name) fnScope.define(fn.name, fn, false)
              for (let idx = 0; idx < fn.params.length; idx++) {
                yield* bindPattern(fnScope, fn.params[idx]!, args[idx], true)
              }
              if (fn.restParam) {
                yield* bindPattern(fnScope, fn.restParam, args.slice(fn.params.length), true)
              }
              if (Array.isArray(fn.body)) {
                const sig = yield* evalStatements(fn.body, fnScope)
                if (sig.kind === "return") return sig.value
                if (sig.kind === "throw") {
                  const msg = sig.value instanceof Error ? sig.value.message : formatSafeLog(sig.value)
                  return yield* Effect.fail(makeDiagError("ExecutionFailure", "execution_error", msg, loc))
                }
                return undefined
              }
              return yield* evalExpr(fn.body as Expr, fnScope)
            } finally {
              depth -= 1
            }
          })
          if (fn.async) {
            return makeScriptPromise(runFn)
          }
          return yield* runFn
        }

        return yield* Effect.fail(
          makeDiagError("ExecutionFailure", "execution_error", `TypeError: target is not a function`, loc)
        )
      })

    const bindPattern = (
      scope: EnvScope,
      pat: Pattern,
      val: unknown,
      mutable: boolean
    ): Effect.Effect<void, CodeModeError> =>
      Effect.gen(function*() {
        yield* tick(pat.loc)
        switch (pat.type) {
          case "IdentPat":
            scope.define(pat.name, val, mutable)
            return
          case "DefaultPat": {
            const effective = val === undefined ? yield* evalExpr(pat.fallback, scope) : val
            yield* bindPattern(scope, pat.target, effective, mutable)
            return
          }
          case "ArrayPat": {
            if (!Array.isArray(val)) {
              return yield* Effect.fail(
                makeDiagError("ExecutionFailure", "execution_error", "TypeError: cannot destructure non-array", pat.loc)
              )
            }
            for (let idx = 0; idx < pat.elements.length; idx++) {
              const elem = pat.elements[idx]
              if (elem) yield* bindPattern(scope, elem, val[idx], mutable)
            }
            if (pat.rest) {
              yield* bindPattern(scope, pat.rest, val.slice(pat.elements.length), mutable)
            }
            return
          }
          case "ObjectPat": {
            if (val === null || val === undefined || typeof val !== "object") {
              return yield* Effect.fail(
                makeDiagError("ExecutionFailure", "execution_error", "TypeError: cannot destructure null or undefined", pat.loc)
              )
            }
            const rec = val as Record<string, unknown>
            const consumed = new Set<string>()
            for (const prop of pat.properties) {
              assertSafeProp(prop.key, prop.loc)
              consumed.add(prop.key)
              const propVal = Object.prototype.hasOwnProperty.call(rec, prop.key) ? rec[prop.key] : undefined
              yield* bindPattern(scope, prop.target, propVal, mutable)
            }
            if (pat.rest) {
              const restObj: Record<string, unknown> = Object.create(null)
              for (const key of Object.keys(rec)) {
                if (!consumed.has(key) && !FORBIDDEN_PROPS.has(key)) {
                  restObj[key] = rec[key]
                }
              }
              yield* bindPattern(scope, pat.rest, restObj, mutable)
            }
            return
          }
        }
      })

    const getProperty = (
      obj: unknown,
      key: string,
      loc: SourceLocation
    ): Effect.Effect<unknown, CodeModeError> =>
      Effect.gen(function*() {
        assertSafeProp(key, loc)
        if (obj === null || obj === undefined) {
          return yield* Effect.fail(
            makeDiagError("ExecutionFailure", "execution_error", `TypeError: Cannot read properties of ${String(obj)} (reading '${key}')`, loc)
          )
        }
        if (isToolRef(obj)) {
          return makeToolRef([...obj.segments, key])
        }
        if (Array.isArray(obj)) {
          if (key === "length") return obj.length
          if (/^\d+$/.test(key)) return obj[Number(key)]
          return resolveArrayMethod(obj, key, loc)
        }
        if (typeof obj === "string") {
          if (key === "length") return obj.length
          if (/^\d+$/.test(key)) return obj[Number(key)]
          return resolveStringMethod(obj, key)
        }
        if (typeof obj === "number") {
          return resolveNumberMethod(obj, key)
        }
        if (obj instanceof Map) {
          if (key === "size") return obj.size
          return resolveMapMethod(obj, key)
        }
        if (obj instanceof Set) {
          if (key === "size") return obj.size
          return resolveSetMethod(obj, key)
        }
        if (obj instanceof RegExp) {
          if (key === "source") return obj.source
          if (key === "flags") return obj.flags
          if (key === "global") return obj.global
          if (key === "ignoreCase") return obj.ignoreCase
          if (key === "multiline") return obj.multiline
          if (key === "test") return makeHostFn("RegExp.test", (_t, args) => Effect.succeed(obj.test(String(args[0] ?? ""))))
          if (key === "exec") return makeHostFn("RegExp.exec", (_t, args) => Effect.succeed(obj.exec(String(args[0] ?? ""))))
          return undefined
        }
        if (obj instanceof Date) {
          if (key === "getTime") return makeHostFn("Date.getTime", () => Effect.succeed(obj.getTime()))
          if (key === "toISOString") return makeHostFn("Date.toISOString", () => Effect.succeed(obj.toISOString()))
          if (key === "getUTCFullYear") return makeHostFn("Date.getUTCFullYear", () => Effect.succeed(obj.getUTCFullYear()))
          if (key === "getUTCMonth") return makeHostFn("Date.getUTCMonth", () => Effect.succeed(obj.getUTCMonth()))
          if (key === "getUTCDate") return makeHostFn("Date.getUTCDate", () => Effect.succeed(obj.getUTCDate()))
          return undefined
        }
        if (obj instanceof URL) {
          if (key === "href" || key === "origin" || key === "protocol" || key === "host" || key === "hostname" || key === "port" || key === "pathname" || key === "search" || key === "hash") {
            return obj[key]
          }
          if (key === "searchParams") return obj.searchParams
          if (key === "toString") return makeHostFn("URL.toString", () => Effect.succeed(obj.toString()))
          return undefined
        }
        if (obj instanceof URLSearchParams) {
          if (key === "get") return makeHostFn("URLSearchParams.get", (_t, a) => Effect.succeed(obj.get(String(a[0] ?? ""))))
          if (key === "getAll") return makeHostFn("URLSearchParams.getAll", (_t, a) => Effect.succeed(obj.getAll(String(a[0] ?? ""))))
          if (key === "has") return makeHostFn("URLSearchParams.has", (_t, a) => Effect.succeed(obj.has(String(a[0] ?? ""))))
          if (key === "set") return makeHostFn("URLSearchParams.set", (_t, a) => { obj.set(String(a[0] ?? ""), String(a[1] ?? "")); return Effect.succeed(undefined) })
          if (key === "append") return makeHostFn("URLSearchParams.append", (_t, a) => { obj.append(String(a[0] ?? ""), String(a[1] ?? "")); return Effect.succeed(undefined) })
          if (key === "delete") return makeHostFn("URLSearchParams.delete", (_t, a) => { obj.delete(String(a[0] ?? "")); return Effect.succeed(undefined) })
          if (key === "entries") return makeHostFn("URLSearchParams.entries", () => Effect.succeed(Array.from(obj.entries())))
          if (key === "toString") return makeHostFn("URLSearchParams.toString", () => Effect.succeed(obj.toString()))
          return undefined
        }
        if (obj instanceof Error) {
          if (key === "name") return obj.name
          if (key === "message") return obj.message
          return undefined
        }
        if (typeof obj === "object") {
          const rec = obj as Record<string, unknown>
          if (Object.prototype.hasOwnProperty.call(rec, key)) {
            return rec[key]
          }
          return undefined
        }
        return undefined
      })

    const resolveArrayMethod = (arr: Array<unknown>, key: string, _loc: SourceLocation): unknown => {
      switch (key) {
        case "map":
          return makeHostFn("Array.map", (_t, args, loc) =>
            Effect.gen(function*() {
              const fn = args[0]
              const out: Array<unknown> = []
              for (let idx = 0; idx < arr.length; idx++) {
                out.push(yield* callValue(fn, undefined, [arr[idx], idx, arr], loc))
              }
              return out
            })
          )
        case "filter":
          return makeHostFn("Array.filter", (_t, args, loc) =>
            Effect.gen(function*() {
              const fn = args[0]
              const out: Array<unknown> = []
              for (let idx = 0; idx < arr.length; idx++) {
                const keep = yield* callValue(fn, undefined, [arr[idx], idx, arr], loc)
                if (keep) out.push(arr[idx])
              }
              return out
            })
          )
        case "forEach":
          return makeHostFn("Array.forEach", (_t, args, loc) =>
            Effect.gen(function*() {
              const fn = args[0]
              for (let idx = 0; idx < arr.length; idx++) {
                yield* callValue(fn, undefined, [arr[idx], idx, arr], loc)
              }
              return undefined
            })
          )
        case "flatMap":
          return makeHostFn("Array.flatMap", (_t, args, loc) =>
            Effect.gen(function*() {
              const fn = args[0]
              const out: Array<unknown> = []
              for (let idx = 0; idx < arr.length; idx++) {
                const res = yield* callValue(fn, undefined, [arr[idx], idx, arr], loc)
                if (Array.isArray(res)) out.push(...res)
                else out.push(res)
              }
              return out
            })
          )
        case "reduce":
          return makeHostFn("Array.reduce", (_t, args, loc) =>
            Effect.gen(function*() {
              const fn = args[0]
              let acc: unknown
              let startIdx = 0
              if (args.length >= 2) {
                acc = args[1]
              } else {
                if (arr.length === 0) {
                  return yield* Effect.fail(makeDiagError("ExecutionFailure", "execution_error", "Reduce of empty array with no initial value", loc))
                }
                acc = arr[0]
                startIdx = 1
              }
              for (let idx = startIdx; idx < arr.length; idx++) {
                acc = yield* callValue(fn, undefined, [acc, arr[idx], idx, arr], loc)
              }
              return acc
            })
          )
        case "find":
          return makeHostFn("Array.find", (_t, args, loc) =>
            Effect.gen(function*() {
              const fn = args[0]
              for (let idx = 0; idx < arr.length; idx++) {
                if (yield* callValue(fn, undefined, [arr[idx], idx, arr], loc)) return arr[idx]
              }
              return undefined
            })
          )
        case "findIndex":
          return makeHostFn("Array.findIndex", (_t, args, loc) =>
            Effect.gen(function*() {
              const fn = args[0]
              for (let idx = 0; idx < arr.length; idx++) {
                if (yield* callValue(fn, undefined, [arr[idx], idx, arr], loc)) return idx
              }
              return -1
            })
          )
        case "some":
          return makeHostFn("Array.some", (_t, args, loc) =>
            Effect.gen(function*() {
              const fn = args[0]
              for (let idx = 0; idx < arr.length; idx++) {
                if (yield* callValue(fn, undefined, [arr[idx], idx, arr], loc)) return true
              }
              return false
            })
          )
        case "every":
          return makeHostFn("Array.every", (_t, args, loc) =>
            Effect.gen(function*() {
              const fn = args[0]
              for (let idx = 0; idx < arr.length; idx++) {
                if (!(yield* callValue(fn, undefined, [arr[idx], idx, arr], loc))) return false
              }
              return true
            })
          )
        case "sort":
          return makeHostFn("Array.sort", (_t, args, loc) =>
            Effect.gen(function*() {
              const cmp = args[0]
              if (cmp === undefined) {
                arr.sort()
                return arr
              }
              // Insertion sort for small/medium sandbox arrays with Effect comparator
              for (let i = 1; i < arr.length; i++) {
                const cur = arr[i]
                let j = i - 1
                while (j >= 0) {
                  const res = Number(yield* callValue(cmp, undefined, [arr[j], cur], loc))
                  if (res > 0) {
                    arr[j + 1] = arr[j]
                    j -= 1
                  } else {
                    break
                  }
                }
                arr[j + 1] = cur
              }
              return arr
            })
          )
        case "push":
          return makeHostFn("Array.push", (_t, args) => Effect.succeed(arr.push(...args)))
        case "pop":
          return makeHostFn("Array.pop", () => Effect.succeed(arr.pop()))
        case "shift":
          return makeHostFn("Array.shift", () => Effect.succeed(arr.shift()))
        case "unshift":
          return makeHostFn("Array.unshift", (_t, args) => Effect.succeed(arr.unshift(...args)))
        case "slice":
          return makeHostFn("Array.slice", (_t, args) => Effect.succeed(arr.slice(args[0] as number | undefined, args[1] as number | undefined)))
        case "splice":
          return makeHostFn("Array.splice", (_t, args) =>
            Effect.succeed(
              args.length <= 1
                ? arr.splice(Number(args[0] ?? 0))
                : arr.splice(Number(args[0] ?? 0), Number(args[1] ?? 0), ...args.slice(2))
            )
          )
        case "concat":
          return makeHostFn("Array.concat", (_t, args) => Effect.succeed(arr.concat(...args)))
        case "join":
          return makeHostFn("Array.join", (_t, args) => Effect.succeed(arr.join(args[0] === undefined ? "," : String(args[0]))))
        case "includes":
          return makeHostFn("Array.includes", (_t, args) => Effect.succeed(arr.includes(args[0], args[1] as number | undefined)))
        case "indexOf":
          return makeHostFn("Array.indexOf", (_t, args) => Effect.succeed(arr.indexOf(args[0], args[1] as number | undefined)))
        case "lastIndexOf":
          return makeHostFn("Array.lastIndexOf", (_t, args) => Effect.succeed(arr.lastIndexOf(args[0])))
        case "reverse":
          return makeHostFn("Array.reverse", () => Effect.succeed(arr.reverse()))
        case "flat":
          return makeHostFn("Array.flat", (_t, args) => Effect.succeed(arr.flat(args[0] as number | undefined)))
        case "at":
          return makeHostFn("Array.at", (_t, args) => Effect.succeed(arr.at(Number(args[0] ?? 0))))
        default:
          return undefined
      }
    }

    const resolveStringMethod = (str: string, key: string): unknown => {
      switch (key) {
        case "trim": return makeHostFn("String.trim", () => Effect.succeed(str.trim()))
        case "trimStart": return makeHostFn("String.trimStart", () => Effect.succeed(str.trimStart()))
        case "trimEnd": return makeHostFn("String.trimEnd", () => Effect.succeed(str.trimEnd()))
        case "toLowerCase": return makeHostFn("String.toLowerCase", () => Effect.succeed(str.toLowerCase()))
        case "toUpperCase": return makeHostFn("String.toUpperCase", () => Effect.succeed(str.toUpperCase()))
        case "includes": return makeHostFn("String.includes", (_t, a) => Effect.succeed(str.includes(String(a[0] ?? ""), a[1] as number | undefined)))
        case "startsWith": return makeHostFn("String.startsWith", (_t, a) => Effect.succeed(str.startsWith(String(a[0] ?? ""), a[1] as number | undefined)))
        case "endsWith": return makeHostFn("String.endsWith", (_t, a) => Effect.succeed(str.endsWith(String(a[0] ?? ""), a[1] as number | undefined)))
        case "indexOf": return makeHostFn("String.indexOf", (_t, a) => Effect.succeed(str.indexOf(String(a[0] ?? ""), a[1] as number | undefined)))
        case "lastIndexOf": return makeHostFn("String.lastIndexOf", (_t, a) => Effect.succeed(str.lastIndexOf(String(a[0] ?? ""))))
        case "slice": return makeHostFn("String.slice", (_t, a) => Effect.succeed(str.slice(a[0] as number | undefined, a[1] as number | undefined)))
        case "substring": return makeHostFn("String.substring", (_t, a) => {
          const s0 = Math.max(0, Number(a[0] ?? 0))
          const s1 = a[1] === undefined ? str.length : Math.max(0, Number(a[1]))
          return Effect.succeed(str.slice(Math.min(s0, s1), Math.max(s0, s1)))
        })
        case "split": return makeHostFn("String.split", (_t, a) => Effect.succeed(str.split(a[0] instanceof RegExp ? a[0] : String(a[0] ?? ""), a[1] as number | undefined)))
        case "replace": return makeHostFn("String.replace", (_t, a) => Effect.succeed(str.replace(a[0] instanceof RegExp ? a[0] : String(a[0] ?? ""), String(a[1] ?? ""))))
        case "replaceAll": return makeHostFn("String.replaceAll", (_t, a) => Effect.succeed(str.replaceAll(a[0] instanceof RegExp ? a[0] : String(a[0] ?? ""), String(a[1] ?? ""))))
        case "match": return makeHostFn("String.match", (_t, a) => Effect.succeed(str.match(a[0] instanceof RegExp ? a[0] : String(a[0] ?? ""))))
        case "padStart": return makeHostFn("String.padStart", (_t, a) => Effect.succeed(str.padStart(Number(a[0] ?? 0), a[1] === undefined ? undefined : String(a[1]))))
        case "padEnd": return makeHostFn("String.padEnd", (_t, a) => Effect.succeed(str.padEnd(Number(a[0] ?? 0), a[1] === undefined ? undefined : String(a[1]))))
        case "repeat": return makeHostFn("String.repeat", (_t, a) => Effect.succeed(str.repeat(Math.max(0, Math.min(1000, Number(a[0] ?? 0))))))
        case "charAt": return makeHostFn("String.charAt", (_t, a) => Effect.succeed(str.charAt(Number(a[0] ?? 0))))
        case "charCodeAt": return makeHostFn("String.charCodeAt", (_t, a) => Effect.succeed(str.charCodeAt(Number(a[0] ?? 0))))
        case "at": return makeHostFn("String.at", (_t, a) => Effect.succeed(str.at(Number(a[0] ?? 0))))
        default: return undefined
      }
    }

    const resolveNumberMethod = (num: number, key: string): unknown => {
      switch (key) {
        case "toFixed": return makeHostFn("Number.toFixed", (_t, a) => Effect.succeed(num.toFixed(a[0] as number | undefined)))
        case "toString": return makeHostFn("Number.toString", (_t, a) => Effect.succeed(num.toString(a[0] as number | undefined)))
        default: return undefined
      }
    }

    const resolveMapMethod = (map: Map<unknown, unknown>, key: string): unknown => {
      switch (key) {
        case "get": return makeHostFn("Map.get", (_t, a) => Effect.succeed(map.get(a[0])))
        case "set": return makeHostFn("Map.set", (_t, a) => { map.set(a[0], a[1]); return Effect.succeed(map) })
        case "has": return makeHostFn("Map.has", (_t, a) => Effect.succeed(map.has(a[0])))
        case "delete": return makeHostFn("Map.delete", (_t, a) => Effect.succeed(map.delete(a[0])))
        case "clear": return makeHostFn("Map.clear", () => { map.clear(); return Effect.succeed(undefined) })
        case "keys": return makeHostFn("Map.keys", () => Effect.succeed(Array.from(map.keys())))
        case "values": return makeHostFn("Map.values", () => Effect.succeed(Array.from(map.values())))
        case "entries": return makeHostFn("Map.entries", () => Effect.succeed(Array.from(map.entries())))
        default: return undefined
      }
    }

    const resolveSetMethod = (set: Set<unknown>, key: string): unknown => {
      switch (key) {
        case "add": return makeHostFn("Set.add", (_t, a) => { set.add(a[0]); return Effect.succeed(set) })
        case "has": return makeHostFn("Set.has", (_t, a) => Effect.succeed(set.has(a[0])))
        case "delete": return makeHostFn("Set.delete", (_t, a) => Effect.succeed(set.delete(a[0])))
        case "clear": return makeHostFn("Set.clear", () => { set.clear(); return Effect.succeed(undefined) })
        case "values": return makeHostFn("Set.values", () => Effect.succeed(Array.from(set.values())))
        default: return undefined
      }
    }

    // ---- Build Safe Root Scope ----
    const rootScope = new EnvScope(null)
    rootScope.define("tools", makeToolRef([]), false)
    rootScope.define("undefined", undefined, false)
    rootScope.define("NaN", Number.NaN, false)
    rootScope.define("Infinity", Number.POSITIVE_INFINITY, false)

    const appendLog = (args: ReadonlyArray<unknown>) => {
      if (logs.length >= maxLogLines) return
      const line = args.map(formatSafeLog).join(" ")
      if (logChars + line.length > maxLogChars) {
        const remaining = maxLogChars - logChars
        if (remaining > 0) {
          logs.push(`${line.slice(0, remaining)}…`)
          logChars = maxLogChars
        }
        return
      }
      logs.push(line)
      logChars += line.length
    }

    rootScope.define(
      "console",
      {
        log: makeHostFn("console.log", (_t, args) => { appendLog(args); return Effect.succeed(undefined) }),
        info: makeHostFn("console.info", (_t, args) => { appendLog(args); return Effect.succeed(undefined) }),
        warn: makeHostFn("console.warn", (_t, args) => { appendLog(args); return Effect.succeed(undefined) }),
        error: makeHostFn("console.error", (_t, args) => { appendLog(args); return Effect.succeed(undefined) })
      },
      false
    )

    rootScope.define(
      "JSON",
      {
        parse: makeHostFn("JSON.parse", (_t, args, loc) =>
          Effect.try({
            try: () => JSON.parse(String(args[0] ?? "")),
            catch: (e) => makeDiagError("ExecutionFailure", "execution_error", e instanceof Error ? e.message : String(e), loc)
          })
        ),
        stringify: makeHostFn("JSON.stringify", (_t, args, loc) =>
          Effect.try({
            try: () => JSON.stringify(args[0], undefined, args[2] as string | number | undefined),
            catch: (e) => makeDiagError("ExecutionFailure", "execution_error", e instanceof Error ? e.message : String(e), loc)
          })
        )
      },
      false
    )

    rootScope.define(
      "Math",
      {
        PI: Math.PI,
        E: Math.E,
        abs: makeHostFn("Math.abs", (_t, a) => Effect.succeed(Math.abs(Number(a[0])))),
        floor: makeHostFn("Math.floor", (_t, a) => Effect.succeed(Math.floor(Number(a[0])))),
        ceil: makeHostFn("Math.ceil", (_t, a) => Effect.succeed(Math.ceil(Number(a[0])))),
        round: makeHostFn("Math.round", (_t, a) => Effect.succeed(Math.round(Number(a[0])))),
        trunc: makeHostFn("Math.trunc", (_t, a) => Effect.succeed(Math.trunc(Number(a[0])))),
        min: makeHostFn("Math.min", (_t, a) => Effect.succeed(Math.min(...a.map(Number)))),
        max: makeHostFn("Math.max", (_t, a) => Effect.succeed(Math.max(...a.map(Number)))),
        pow: makeHostFn("Math.pow", (_t, a) => Effect.succeed(Math.pow(Number(a[0]), Number(a[1])))),
        sqrt: makeHostFn("Math.sqrt", (_t, a) => Effect.succeed(Math.sqrt(Number(a[0])))),
        random: makeHostFn("Math.random", () => Effect.succeed(Math.random()))
      },
      false
    )

    rootScope.define(
      "Object",
      {
        keys: makeHostFn("Object.keys", (_t, a) => Effect.succeed(a[0] && typeof a[0] === "object" ? Object.keys(a[0] as object).filter((k) => !FORBIDDEN_PROPS.has(k)) : [])),
        values: makeHostFn("Object.values", (_t, a) => Effect.succeed(a[0] && typeof a[0] === "object" ? Object.entries(a[0] as object).filter(([k]) => !FORBIDDEN_PROPS.has(k)).map(([, v]) => v) : [])),
        entries: makeHostFn("Object.entries", (_t, a) => Effect.succeed(a[0] && typeof a[0] === "object" ? Object.entries(a[0] as object).filter(([k]) => !FORBIDDEN_PROPS.has(k)) : [])),
        fromEntries: makeHostFn("Object.fromEntries", (_t, a, loc) =>
          Effect.gen(function*() {
            const out: Record<string, unknown> = Object.create(null)
            const entries = Array.isArray(a[0]) ? a[0] : []
            for (const item of entries) {
              if (!Array.isArray(item) || item.length < 2) continue
              const k = String(item[0])
              assertSafeProp(k, loc)
              out[k] = item[1]
            }
            return out
          })
        ),
        assign: makeHostFn("Object.assign", (_t, a, loc) =>
          Effect.gen(function*() {
            const target = (a[0] && typeof a[0] === "object" ? a[0] : Object.create(null)) as Record<string, unknown>
            for (let idx = 1; idx < a.length; idx++) {
              const srcObj = a[idx]
              if (!srcObj || typeof srcObj !== "object") continue
              for (const [k, v] of Object.entries(srcObj as Record<string, unknown>)) {
                assertSafeProp(k, loc)
                target[k] = v
              }
            }
            return target
          })
        ),
        hasOwn: makeHostFn("Object.hasOwn", (_t, a) =>
          Effect.succeed(
            a[0] !== null &&
              a[0] !== undefined &&
              typeof a[0] === "object" &&
              !FORBIDDEN_PROPS.has(String(a[1])) &&
              Object.prototype.hasOwnProperty.call(a[0], String(a[1]))
          )
        )
      },
      false
    )

    rootScope.define(
      "Array",
      {
        isArray: makeHostFn("Array.isArray", (_t, a) => Effect.succeed(Array.isArray(a[0]))),
        from: makeHostFn("Array.from", (_t, a) => {
          const v = a[0]
          if (Array.isArray(v)) return Effect.succeed([...v])
          if (v instanceof Set) return Effect.succeed(Array.from(v))
          if (v instanceof Map) return Effect.succeed(Array.from(v.entries()))
          if (typeof v === "string") return Effect.succeed(Array.from(v))
          return Effect.succeed([])
        }),
        of: makeHostFn("Array.of", (_t, a) => Effect.succeed([...a]))
      },
      false
    )

    const numberGlobal = Object.assign(
      makeHostFn("Number", (_t, a) => Effect.succeed(Number(a[0]))),
      {
        isNaN: makeHostFn("Number.isNaN", (_t, a) => Effect.succeed(Number.isNaN(a[0]))),
        isFinite: makeHostFn("Number.isFinite", (_t, a) => Effect.succeed(Number.isFinite(a[0]))),
        isInteger: makeHostFn("Number.isInteger", (_t, a) => Effect.succeed(Number.isInteger(a[0]))),
        parseInt: makeHostFn("Number.parseInt", (_t, a) => Effect.succeed(Number.parseInt(String(a[0]), a[1] as number | undefined))),
        parseFloat: makeHostFn("Number.parseFloat", (_t, a) => Effect.succeed(Number.parseFloat(String(a[0]))))
      }
    )
    rootScope.define("Number", numberGlobal, false)
    rootScope.define("String", makeHostFn("String", (_t, a) => Effect.succeed(a.length === 0 ? "" : String(a[0]))), false)
    rootScope.define("Boolean", makeHostFn("Boolean", (_t, a) => Effect.succeed(Boolean(a[0]))), false)
    rootScope.define("parseInt", makeHostFn("parseInt", (_t, a) => Effect.succeed(Number.parseInt(String(a[0]), a[1] as number | undefined))), false)
    rootScope.define("parseFloat", makeHostFn("parseFloat", (_t, a) => Effect.succeed(Number.parseFloat(String(a[0])))), false)
    rootScope.define("isNaN", makeHostFn("isNaN", (_t, a) => Effect.succeed(Number.isNaN(Number(a[0])))), false)
    rootScope.define("isFinite", makeHostFn("isFinite", (_t, a) => Effect.succeed(Number.isFinite(Number(a[0])))), false)
    rootScope.define("encodeURIComponent", makeHostFn("encodeURIComponent", (_t, a) => Effect.succeed(encodeURIComponent(String(a[0] ?? "")))), false)
    rootScope.define("decodeURIComponent", makeHostFn("decodeURIComponent", (_t, a) => Effect.succeed(decodeURIComponent(String(a[0] ?? "")))), false)

    const dateGlobal = Object.assign(
      makeHostFn("Date", (_t, a) => Effect.succeed(a.length === 0 ? new Date() : new Date(a[0] as string | number))),
      {
        now: makeHostFn("Date.now", () => Effect.succeed(Date.now())),
        parse: makeHostFn("Date.parse", (_t, a) => Effect.succeed(Date.parse(String(a[0]))))
      }
    )
    rootScope.define("Date", dateGlobal, false)
    rootScope.define("Map", makeHostFn("Map", (_t, a) => Effect.succeed(new Map(Array.isArray(a[0]) ? (a[0] as ReadonlyArray<[unknown, unknown]>) : undefined))), false)
    rootScope.define("Set", makeHostFn("Set", (_t, a) => Effect.succeed(new Set(Array.isArray(a[0]) ? a[0] : undefined))), false)
    rootScope.define("URL", makeHostFn("URL", (_t, a, loc) => Effect.try({ try: () => new URL(String(a[0]), a[1] === undefined ? undefined : String(a[1])), catch: (e) => makeDiagError("ExecutionFailure", "execution_error", String(e), loc) })), false)
    rootScope.define("URLSearchParams", makeHostFn("URLSearchParams", (_t, a) => Effect.succeed(new URLSearchParams(a[0] as string | Record<string, string> | undefined))), false)
    rootScope.define("RegExp", makeHostFn("RegExp", (_t, a, loc) => Effect.try({ try: () => new RegExp(String(a[0] ?? ""), a[1] === undefined ? undefined : String(a[1])), catch: (e) => makeDiagError("ExecutionFailure", "execution_error", String(e), loc) })), false)
    rootScope.define("Error", makeHostFn("Error", (_t, a) => Effect.succeed(new Error(a[0] === undefined ? "" : String(a[0])))), false)
    rootScope.define("TypeError", makeHostFn("TypeError", (_t, a) => Effect.succeed(new TypeError(a[0] === undefined ? "" : String(a[0])))), false)
    rootScope.define("RangeError", makeHostFn("RangeError", (_t, a) => Effect.succeed(new RangeError(a[0] === undefined ? "" : String(a[0])))), false)

    rootScope.define(
      "Promise",
      {
        resolve: makeHostFn("Promise.resolve", (_t, a) => Effect.succeed(makeScriptPromise(Effect.succeed(a[0])))),
        reject: makeHostFn("Promise.reject", (_t, a, loc) =>
          Effect.succeed(
            makeScriptPromise(
              Effect.fail(makeDiagError("ExecutionFailure", "execution_error", a[0] instanceof Error ? a[0].message : formatSafeLog(a[0]), loc))
            )
          )
        ),
        all: makeHostFn("Promise.all", (_t, a) => {
          const items = Array.isArray(a[0]) ? a[0] : []
          return Effect.succeed(
            makeScriptPromise(
              Effect.forEach(items, (item) => unwrapPromise(item), { concurrency: 8 })
            )
          )
        }),
        allSettled: makeHostFn("Promise.allSettled", (_t, a) => {
          const items = Array.isArray(a[0]) ? a[0] : []
          return Effect.succeed(
            makeScriptPromise(
              Effect.forEach(
                items,
                (item) =>
                  unwrapPromise(item).pipe(
                    Effect.result,
                    Effect.map((r) =>
                      r._tag === "Success"
                        ? { status: "fulfilled", value: r.success }
                        : { status: "rejected", reason: r.failure.diagnostic.message }
                    )
                  ),
                { concurrency: 8 }
              )
            )
          )
        }),
        race: makeHostFn("Promise.race", (_t, a) => {
          const items = Array.isArray(a[0]) ? a[0] : []
          if (items.length === 0) return Effect.succeed(makeScriptPromise(Effect.succeed(undefined)))
          return Effect.succeed(
            makeScriptPromise(Effect.raceAll(items.map((item) => unwrapPromise(item))))
          )
        })
      },
      false
    )

    // ---- Statement & Expression Evaluators ----

    const evalStatements = (
      stmts: ReadonlyArray<Stmt>,
      scope: EnvScope
    ): Effect.Effect<ControlSignal, CodeModeError> =>
      Effect.gen(function*() {
        // Hoist function declarations
        for (const s of stmts) {
          if (s.type === "FnDecl") {
            const fnVal: UserFnValue = {
              [USER_FN_TAG]: true,
              name: s.name,
              async: s.async,
              params: s.params,
              ...(s.restParam ? { restParam: s.restParam } : {}),
              body: s.body,
              closure: scope
            }
            scope.define(s.name, fnVal, true)
          }
        }
        let lastVal: unknown = undefined
        for (const s of stmts) {
          const sig = yield* evalStmt(s, scope)
          if (sig.kind !== "normal") return sig
          lastVal = sig.value
        }
        return { kind: "normal", value: lastVal }
      })

    const evalStmt = (stmt: Stmt, scope: EnvScope): Effect.Effect<ControlSignal, CodeModeError> =>
      Effect.gen(function*() {
        yield* tick(stmt.loc)
        switch (stmt.type) {
          case "Empty":
          case "FnDecl":
            return { kind: "normal", value: undefined }
          case "Block":
            return yield* evalStatements(stmt.body, new EnvScope(scope))
          case "VarDecl": {
            for (const d of stmt.decls) {
              const initVal = d.init ? yield* evalExpr(d.init, scope) : undefined
              yield* bindPattern(scope, d.pattern, initVal, stmt.kind !== "const")
            }
            return { kind: "normal", value: undefined }
          }
          case "ExprStmt": {
            const val = yield* evalExpr(stmt.expr, scope)
            return { kind: "normal", value: val }
          }
          case "Return": {
            const val = stmt.argument ? yield* evalExpr(stmt.argument, scope) : undefined
            return { kind: "return", value: yield* unwrapPromise(val) }
          }
          case "Throw": {
            const val = yield* evalExpr(stmt.argument, scope)
            return { kind: "throw", value: val }
          }
          case "Break":
            return { kind: "break" }
          case "Continue":
            return { kind: "continue" }
          case "If": {
            const test = yield* evalExpr(stmt.test, scope)
            if (test) return yield* evalStmt(stmt.consequent, scope)
            if (stmt.alternate) return yield* evalStmt(stmt.alternate, scope)
            return { kind: "normal", value: undefined }
          }
          case "While": {
            while (true) {
              yield* tick(stmt.loc)
              const cond = yield* evalExpr(stmt.test, scope)
              if (!cond) break
              const sig = yield* evalStmt(stmt.body, scope)
              if (sig.kind === "break") break
              if (sig.kind === "continue") continue
              if (sig.kind !== "normal") return sig
            }
            return { kind: "normal", value: undefined }
          }
          case "DoWhile": {
            while (true) {
              yield* tick(stmt.loc)
              const sig = yield* evalStmt(stmt.body, scope)
              if (sig.kind === "break") break
              if (sig.kind !== "continue" && sig.kind !== "normal") return sig
              const cond = yield* evalExpr(stmt.test, scope)
              if (!cond) break
            }
            return { kind: "normal", value: undefined }
          }
          case "For": {
            const loopScope = new EnvScope(scope)
            if (stmt.init) {
              if ("type" in stmt.init && (stmt.init.type === "VarDecl" || stmt.init.type === "ExprStmt")) {
                yield* evalStmt(stmt.init as Stmt, loopScope)
              } else {
                yield* evalExpr(stmt.init as Expr, loopScope)
              }
            }
            while (true) {
              yield* tick(stmt.loc)
              if (stmt.test) {
                const cond = yield* evalExpr(stmt.test, loopScope)
                if (!cond) break
              }
              const sig = yield* evalStmt(stmt.body, loopScope)
              if (sig.kind === "break") break
              if (sig.kind !== "continue" && sig.kind !== "normal") return sig
              if (stmt.update) yield* evalExpr(stmt.update, loopScope)
            }
            return { kind: "normal", value: undefined }
          }
          case "ForOfIn": {
            const rawIter = yield* evalExpr(stmt.iterable, scope)
            let items: ReadonlyArray<unknown>
            if (stmt.mode === "in") {
              items =
                rawIter && typeof rawIter === "object"
                  ? Object.keys(rawIter as object).filter((k) => !FORBIDDEN_PROPS.has(k))
                  : []
            } else if (Array.isArray(rawIter)) {
              items = rawIter
            } else if (typeof rawIter === "string") {
              items = Array.from(rawIter)
            } else if (rawIter instanceof Set) {
              items = Array.from(rawIter)
            } else if (rawIter instanceof Map) {
              items = Array.from(rawIter.entries())
            } else {
              return yield* Effect.fail(
                makeDiagError("ExecutionFailure", "execution_error", "TypeError: value is not iterable in for..of", stmt.loc)
              )
            }
            for (const item of items) {
              yield* tick(stmt.loc)
              const iterScope = new EnvScope(scope)
              if (stmt.declKind) {
                yield* bindPattern(iterScope, stmt.target, item, stmt.declKind !== "const")
              } else if (stmt.target.type === "IdentPat") {
                scope.assign(stmt.target.name, item, stmt.target.loc)
              }
              const sig = yield* evalStmt(stmt.body, iterScope)
              if (sig.kind === "break") break
              if (sig.kind === "continue") continue
              if (sig.kind !== "normal") return sig
            }
            return { kind: "normal", value: undefined }
          }
          case "Switch": {
            const disc = yield* evalExpr(stmt.discriminant, scope)
            let matched = false
            let defaultIdx = -1
            for (let idx = 0; idx < stmt.cases.length; idx++) {
              const c = stmt.cases[idx]!
              if (!c.test) {
                defaultIdx = idx
                continue
              }
              if (!matched) {
                const testVal = yield* evalExpr(c.test, scope)
                if (testVal === disc) matched = true
              }
              if (matched) {
                const sig = yield* evalStatements(c.consequent, scope)
                if (sig.kind === "break") return { kind: "normal", value: undefined }
                if (sig.kind !== "normal") return sig
              }
            }
            if (!matched && defaultIdx >= 0) {
              for (let idx = defaultIdx; idx < stmt.cases.length; idx++) {
                const sig = yield* evalStatements(stmt.cases[idx]!.consequent, scope)
                if (sig.kind === "break") return { kind: "normal", value: undefined }
                if (sig.kind !== "normal") return sig
              }
            }
            return { kind: "normal", value: undefined }
          }
          case "Try": {
            let outcome: ControlSignal
            const tryRes = yield* evalStmt(stmt.block, scope).pipe(Effect.result)
            if (tryRes._tag === "Failure") {
              const err = tryRes.failure
              // Never allow catch blocks to swallow hard security or budget errors
              if (
                err.diagnostic.kind === "SandboxDenied" ||
                err.diagnostic.kind === "StepLimitExceeded" ||
                err.diagnostic.kind === "ToolCallLimitExceeded" ||
                err.diagnostic.kind === "TimeoutExceeded"
              ) {
                return yield* Effect.fail(err)
              }
              outcome = { kind: "throw", value: new Error(err.diagnostic.message) }
            } else {
              outcome = tryRes.success
            }

            if (outcome.kind === "throw" && stmt.handler) {
              const catchScope = new EnvScope(scope)
              if (stmt.catchParam) {
                yield* bindPattern(catchScope, stmt.catchParam, outcome.value, true)
              }
              outcome = yield* evalStmt(stmt.handler, catchScope)
            }
            if (stmt.finalizer) {
              const fin = yield* evalStmt(stmt.finalizer, scope)
              if (fin.kind !== "normal") return fin
            }
            return outcome
          }
        }
      })

    const evalExpr = (expr: Expr, scope: EnvScope): Effect.Effect<unknown, CodeModeError> =>
      Effect.gen(function*() {
        yield* tick(expr.loc)
        switch (expr.type) {
          case "Literal":
            return expr.value
          case "Regex":
            return yield* Effect.try({
              try: () => new RegExp(expr.pattern, expr.flags),
              catch: (e) => makeDiagError("ParseError", "parse_error", String(e), expr.loc)
            })
          case "Ident":
            return scope.lookup(expr.name, expr.loc)
          case "Template": {
            let out = expr.quasis[0] ?? ""
            for (let idx = 0; idx < expr.exprs.length; idx++) {
              const v = yield* evalExpr(expr.exprs[idx]!, scope)
              out += String(v) + (expr.quasis[idx + 1] ?? "")
            }
            return out
          }
          case "ArrayExpr": {
            const out: Array<unknown> = []
            for (const item of expr.elements) {
              const val = yield* evalExpr(item.expr, scope)
              if (item.spread) {
                if (Array.isArray(val)) out.push(...val)
                else if (val instanceof Set) out.push(...val)
                else return yield* Effect.fail(makeDiagError("ExecutionFailure", "execution_error", "TypeError: spread target is not iterable", expr.loc))
              } else {
                out.push(val)
              }
            }
            return out
          }
          case "ObjectExpr": {
            const out: Record<string, unknown> = Object.create(null)
            for (const prop of expr.properties) {
              if (prop.kind === "spread") {
                const val = yield* evalExpr(prop.expr, scope)
                if (val && typeof val === "object") {
                  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
                    assertSafeProp(k, prop.loc)
                    out[k] = v
                  }
                }
              } else {
                const key = prop.computed ? String(yield* evalExpr(prop.key as Expr, scope)) : (prop.key as string)
                assertSafeProp(key, prop.loc)
                out[key] = yield* evalExpr(prop.value, scope)
              }
            }
            return out
          }
          case "FnExpr":
            return {
              [USER_FN_TAG]: true,
              ...(expr.name ? { name: expr.name } : {}),
              async: expr.async,
              params: expr.params,
              ...(expr.restParam ? { restParam: expr.restParam } : {}),
              body: expr.body,
              closure: scope
            } satisfies UserFnValue
          case "Await": {
            const val = yield* evalExpr(expr.arg, scope)
            return yield* unwrapPromise(val)
          }
          case "Unary": {
            if (expr.op === "typeof") {
              if (expr.arg.type === "Ident" && !scope.has(expr.arg.name) && !FORBIDDEN_IDENTIFIERS.has(expr.arg.name)) {
                return "undefined"
              }
              const v = yield* evalExpr(expr.arg, scope)
              if (isUserFn(v) || isHostFn(v) || isToolRef(v)) return "function"
              return typeof v
            }
            const v = yield* evalExpr(expr.arg, scope)
            switch (expr.op) {
              case "!": return !v
              case "-": return -Number(v)
              case "+": return +Number(v)
              case "~": return ~Number(v)
              case "void": return undefined
              default: return undefined
            }
          }
          case "Update": {
            const delta = expr.op === "++" ? 1 : -1
            if (expr.arg.type === "Ident") {
              const prev = Number(scope.lookup(expr.arg.name, expr.arg.loc))
              const next = prev + delta
              scope.assign(expr.arg.name, next, expr.arg.loc)
              return expr.prefix ? next : prev
            }
            if (expr.arg.type === "Member") {
              const obj = yield* evalExpr(expr.arg.object, scope)
              const key = expr.arg.computed ? String(yield* evalExpr(expr.arg.property as Expr, scope)) : (expr.arg.property as string)
              assertSafeProp(key, expr.arg.loc)
              if (!obj || typeof obj !== "object") {
                return yield* Effect.fail(makeDiagError("ExecutionFailure", "execution_error", "TypeError: cannot update property on non-object", expr.loc))
              }
              const rec = obj as Record<string, unknown>
              const prev = Number(rec[key])
              const next = prev + delta
              rec[key] = next
              return expr.prefix ? next : prev
            }
            return yield* Effect.fail(makeDiagError("ParseError", "parse_error", "Invalid update target", expr.loc))
          }
          case "Binary": {
            const l = yield* evalExpr(expr.left, scope)
            const r = yield* evalExpr(expr.right, scope)
            switch (expr.op) {
              case "+":
                return typeof l === "string" || typeof r === "string"
                  ? `${String(l)}${String(r)}`
                  : Number(l) + Number(r)
              case "-": return Number(l) - Number(r)
              case "*": return Number(l) * Number(r)
              case "/": return Number(l) / Number(r)
              case "%": return Number(l) % Number(r)
              case "**": return Number(l) ** Number(r)
              case "===": return l === r
              case "!==": return l !== r
              case "==": return l == r
              case "!=": return l != r
              case "<": return (l as number) < (r as number)
              case "<=": return (l as number) <= (r as number)
              case ">": return (l as number) > (r as number)
              case ">=": return (l as number) >= (r as number)
              case "&": return Number(l) & Number(r)
              case "|": return Number(l) | Number(r)
              case "^": return Number(l) ^ Number(r)
              case "<<": return Number(l) << Number(r)
              case ">>": return Number(l) >> Number(r)
              case ">>>": return Number(l) >>> Number(r)
              case "in": {
                const k = String(l)
                assertSafeProp(k, expr.loc)
                return r !== null && r !== undefined && typeof r === "object" && Object.prototype.hasOwnProperty.call(r, k)
              }
              case "instanceof":
                return false
              default:
                return undefined
            }
          }
          case "Logical": {
            const l = yield* evalExpr(expr.left, scope)
            if (expr.op === "&&") return l ? yield* evalExpr(expr.right, scope) : l
            if (expr.op === "||") return l ? l : yield* evalExpr(expr.right, scope)
            return l !== null && l !== undefined ? l : yield* evalExpr(expr.right, scope)
          }
          case "Conditional": {
            const test = yield* evalExpr(expr.test, scope)
            return test ? yield* evalExpr(expr.consequent, scope) : yield* evalExpr(expr.alternate, scope)
          }
          case "Sequence": {
            let last: unknown
            for (const item of expr.exprs) {
              last = yield* evalExpr(item, scope)
            }
            return last
          }
          case "Assign": {
            const applyOp = (cur: unknown, rhs: unknown): unknown => {
              switch (expr.op) {
                case "=": return rhs
                case "+=": return typeof cur === "string" || typeof rhs === "string" ? `${String(cur)}${String(rhs)}` : Number(cur) + Number(rhs)
                case "-=": return Number(cur) - Number(rhs)
                case "*=": return Number(cur) * Number(rhs)
                case "/=": return Number(cur) / Number(rhs)
                case "%=": return Number(cur) % Number(rhs)
                case "**=": return Number(cur) ** Number(rhs)
                case "&&=": return cur ? rhs : cur
                case "||=": return cur ? cur : rhs
                case "??=": return cur !== null && cur !== undefined ? cur : rhs
                default: return rhs
              }
            }
            if (expr.left.type === "Ident") {
              const cur = expr.op === "=" ? undefined : scope.lookup(expr.left.name, expr.left.loc)
              const rhs = yield* evalExpr(expr.right, scope)
              const nextVal = applyOp(cur, rhs)
              return scope.assign(expr.left.name, nextVal, expr.left.loc)
            }
            if (expr.left.type === "Member") {
              const obj = yield* evalExpr(expr.left.object, scope)
              const key = expr.left.computed
                ? String(yield* evalExpr(expr.left.property as Expr, scope))
                : (expr.left.property as string)
              assertSafeProp(key, expr.left.loc)
              if (!obj || typeof obj !== "object") {
                return yield* Effect.fail(makeDiagError("ExecutionFailure", "execution_error", "TypeError: cannot set property on non-object", expr.loc))
              }
              const rec = obj as Record<string, unknown>
              const rhs = yield* evalExpr(expr.right, scope)
              const nextVal = applyOp(rec[key], rhs)
              rec[key] = nextVal
              return nextVal
            }
            return yield* Effect.fail(makeDiagError("ParseError", "parse_error", "Invalid assignment target", expr.loc))
          }
          case "Member": {
            const obj = yield* evalExpr(expr.object, scope)
            if (expr.optional && (obj === null || obj === undefined)) {
              return undefined
            }
            const key = expr.computed ? String(yield* evalExpr(expr.property as Expr, scope)) : (expr.property as string)
            return yield* getProperty(obj, key, expr.loc)
          }
          case "Call": {
            let thisArg: unknown = undefined
            let callee: unknown
            if (expr.callee.type === "Member") {
              thisArg = yield* evalExpr(expr.callee.object, scope)
              if (expr.callee.optional && (thisArg === null || thisArg === undefined)) {
                return undefined
              }
              const key = expr.callee.computed
                ? String(yield* evalExpr(expr.callee.property as Expr, scope))
                : (expr.callee.property as string)
              callee = yield* getProperty(thisArg, key, expr.callee.loc)
            } else {
              callee = yield* evalExpr(expr.callee, scope)
            }
            if (expr.optional && (callee === null || callee === undefined)) {
              return undefined
            }
            const args: Array<unknown> = []
            for (const a of expr.args) {
              const v = yield* evalExpr(a.expr, scope)
              if (a.spread) {
                if (Array.isArray(v)) args.push(...v)
                else if (v instanceof Set) args.push(...v)
                else return yield* Effect.fail(makeDiagError("ExecutionFailure", "execution_error", "TypeError: spread argument is not iterable", expr.loc))
              } else {
                args.push(v)
              }
            }
            return yield* callValue(callee, thisArg, args, expr.loc)
          }
        }
      })

    const programEffect: Effect.Effect<CodeModeRunResult> = evalStatements(ast, rootScope).pipe(
      Effect.catchDefect((defect) =>
        defect instanceof CodeModeError ? Effect.fail(defect) : Effect.die(defect)
      ),
      Effect.flatMap((sig): Effect.Effect<CodeModeRunResult, CodeModeError> => {
        if (sig.kind === "return") {
          return Effect.succeed({ ok: true, value: sig.value, logs, steps })
        }
        if (sig.kind === "throw") {
          const msg = sig.value instanceof Error ? sig.value.message : formatSafeLog(sig.value)
          return Effect.fail(makeDiagError("ExecutionFailure", "execution_error", msg))
        }
        if (sig.kind !== "normal") {
          return Effect.succeed({ ok: true, value: undefined, logs, steps })
        }
        return unwrapPromise(sig.value).pipe(
          Effect.map((val) => ({ ok: true as const, value: val, logs, steps }))
        )
      }),
      Effect.catch((err: CodeModeError) =>
        Effect.succeed<CodeModeRunResult>({
          ok: false,
          diagnostic: err.diagnostic,
          logs,
          steps
        })
      )
    )

    if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
      return yield* programEffect.pipe(
        Effect.timeoutOption(options.timeoutMs),
        Effect.map((opt) =>
          opt._tag === "Some"
            ? opt.value
            : {
                ok: false as const,
                diagnostic: {
                  kind: "TimeoutExceeded" as const,
                  code: "budget_exceeded",
                  message: `BudgetExceeded: execution timed out after ${options.timeoutMs}ms`
                },
                logs,
                steps
              }
        )
      )
    }

    return yield* programEffect
  })
