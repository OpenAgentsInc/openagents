/**
 * Pre-validation JSON-Schema-guided tool input & tool name repair (`ToolInputRepair`).
 *
 * Compiles JSON Schema nodes once (`WeakMap<object, CompiledNode>`) and losslessly repairs
 * common LLM parameter mistakes before schema validation:
 * - Stringified root or nested JSON objects/arrays (`'{"limit":"20"}'` -> `{ limit: 20 }`)
 * - Closed objects (`additionalProperties: false`): strips hallucinated extra keys once required keys hold
 * - Optional `null` or `{}` placeholders: drops `null` / empty `{}` on non-nullable optional fields
 * - Numeric or boolean strings (`"20"` -> `20`, `"false"` -> `false`) including nullable fields/unions
 * - Single compatible scalar/object wrapped into `[item]` when schema expects `array`
 * - Positional tuples (`prefixItems` / array `items`), typed `additionalProperties` dictionaries, and local `$ref`s
 * - Schema-guarded parameter aliases (`cwd` -> `workdir`, `file_path` -> `path` / `filePath`,
 *   `old_string` -> `oldString`, `new_string` -> `newString`, `replace_all` -> `replaceAll`)
 * - `<tool-repair>` feedback note formatting
 *
 * Adapted from `anomalyco/opencode` (`packages/core/src/plugin/tool-input-repair.ts` @ `611984b651`,
 * MIT License, Copyright (c) Anomaly).
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  assertMcpWireJsonSafe,
  DuplicateJsonKeyWireError
} from "../mcp/mcpWireGuard.ts"
import { extractAllMutationTargetPaths } from "../sandbox/hostShellSandboxPolicy.ts"
import { isHardProtectedHookWritePath } from "./workspace/pathConfinement.ts"

const rawDecodeJsonUnknown = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

function decodeJsonUnknown(raw: string): Option.Option<unknown> {
  try {
    assertMcpWireJsonSafe(raw)
  } catch {
    return Option.none()
  }
  return rawDecodeJsonUnknown(raw)
}

export const DEFAULT_TOOL_REPAIR_MAX_DEPTH = 6

export type JsonSchemaLike = Readonly<Record<string, unknown>>

export interface RepairToolInputOptions {
  readonly toolName?: string | undefined
  readonly maxDepth?: number | undefined
}

export interface ToolInputRepairResult<T = unknown> {
  readonly value: T
  readonly repairs: ReadonlyArray<string>
  readonly repairNote?: string | undefined
}

export interface RawToolArgsRepairResult {
  readonly ok: boolean
  readonly rawArgs: string
  readonly parsed: unknown
  readonly repairs: ReadonlyArray<string>
  readonly repairNote?: string | undefined
  readonly wireGuardError?: DuplicateJsonKeyWireError | undefined
}

export interface ToolNameAliasResolution {
  readonly toolName: string
  readonly aliased: boolean
  readonly repairNote?: string | undefined
}

/**
 * Cross-harness tool name aliases resolved only when no registered tool already owns `calledName`.
 */
export const DEFAULT_TOOL_NAME_ALIASES: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
  ["bash", ["shell", "Bash"]],
  ["Bash", ["bash", "shell"]],
  ["shell", ["bash", "Bash"]],
  ["Shell", ["shell", "bash"]],
  ["Read", ["read"]],
  ["Write", ["write"]],
  ["Edit", ["edit"]],
  ["Glob", ["glob"]],
  ["Grep", ["grep"]],
  ["LS", ["list"]]
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Format `<tool-repair>` note lines for model feedback when repairs occurred.
 */
export function formatToolRepairNote(repairs: ReadonlyArray<string>): string | undefined {
  if (repairs.length === 0) return undefined
  return `<tool-repair>\n${repairs.join("\n")}\n</tool-repair>`
}

/**
 * Resolve cross-harness tool name aliases (`bash` <-> `shell`, capitalized `Read` -> `read`, etc.)
 * strictly when `availableTools` does not already contain `calledName`.
 */
export function resolveToolNameAlias(
  calledName: string,
  availableTools: ReadonlySet<string>,
  aliases: ReadonlyMap<string, ReadonlyArray<string>> = DEFAULT_TOOL_NAME_ALIASES
): ToolNameAliasResolution {
  if (availableTools.has(calledName)) {
    return { toolName: calledName, aliased: false }
  }
  const candidates = aliases.get(calledName)
  if (candidates) {
    for (const target of candidates) {
      if (availableTools.has(target)) {
        const message = `There is no "${calledName}" tool, so this ran as "${target}". Call "${target}" next time.`
        return {
          toolName: target,
          aliased: true,
          repairNote: formatToolRepairNote([message])
        }
      }
    }
  }
  return { toolName: calledName, aliased: false }
}

type CompiledField = {
  readonly schema: JsonSchemaLike | undefined
  readonly dropsNull: boolean
  readonly dropsEmpty: boolean
}

type CompiledNode =
  | { readonly kind: "none" }
  | { readonly kind: "ref"; readonly defs: "$defs" | "definitions"; readonly name: string }
  | {
      readonly kind: "types"
      readonly types: ReadonlySet<unknown>
      readonly narrowed: JsonSchemaLike
    }
  | {
      readonly kind: "union"
      readonly types: ReadonlySet<unknown>
      readonly candidate: JsonSchemaLike
    }
  | { readonly kind: "number"; readonly integer: boolean }
  | { readonly kind: "boolean" }
  | {
      readonly kind: "object"
      readonly fields: ReadonlyMap<string, CompiledField>
      readonly required: ReadonlyArray<PropertyKey>
      readonly closed: boolean
      readonly extra: JsonSchemaLike | undefined
    }
  | {
      readonly kind: "array"
      readonly tuple: ReadonlyArray<JsonSchemaLike | undefined> | undefined
      readonly rest: JsonSchemaLike | undefined
      readonly wrap: JsonSchemaLike | undefined
    }

const REMOVED_SENTINEL = Symbol("ToolInputRepair.removed")
const compiledNodes = new WeakMap<object, CompiledNode>()

/**
 * Ordered `(aliasKey, canonicalTargetCandidates)` pairs applied on object schemas ONLY when:
 * 1. `aliasKey` is present on the input object (`value[aliasKey] !== undefined`)
 * 2. `aliasKey` is NOT declared in the schema's `properties`
 * 3. `targetKey` IS declared in the schema's `properties`
 * 4. `targetKey` is not already populated on the input object
 */
const SCHEMA_PARAMETER_ALIASES: ReadonlyArray<
  readonly [aliasKey: string, targets: ReadonlyArray<string>]
> = [
  ["cwd", ["workdir"]],
  ["working_directory", ["workdir", "cwd"]],
  ["workdir", ["cwd"]],
  ["file_path", ["path", "filePath", "notebook_path"]],
  ["filepath", ["path", "filePath"]],
  ["filePath", ["path"]],
  ["path", ["filePath"]],
  ["old_string", ["oldString"]],
  ["oldString", ["old_string"]],
  ["oldText", ["oldString", "old_string"]],
  ["old_text", ["oldString", "old_string"]],
  ["new_string", ["newString"]],
  ["newString", ["new_string"]],
  ["newText", ["newString", "new_string"]],
  ["new_text", ["newString", "new_string"]],
  ["replace_all", ["replaceAll"]],
  ["replaceAll", ["replace_all"]],
  ["start_anchor", ["startAnchor"]],
  ["startAnchor", ["start_anchor"]],
  ["end_anchor", ["endAnchor"]],
  ["endAnchor", ["end_anchor"]],
  ["timeout_ms", ["timeoutMs", "timeout"]],
  ["timeout", ["timeoutMs"]]
]

function getCompiledNode(schema: JsonSchemaLike): CompiledNode {
  const cached = compiledNodes.get(schema)
  if (cached) return cached
  const compiled = compileSchemaNode(schema)
  compiledNodes.set(schema, compiled)
  return compiled
}

function compileSchemaNode(schema: JsonSchemaLike): CompiledNode {
  const ref = schema["$ref"]
  if (typeof ref === "string") {
    const defs = /^#\/\$defs\/[^/]+$/.test(ref)
      ? ("$defs" as const)
      : /^#\/definitions\/[^/]+$/.test(ref)
        ? ("definitions" as const)
        : undefined
    if (!defs) return { kind: "none" }
    const name = ref
      .slice(ref.lastIndexOf("/") + 1)
      .replaceAll("~1", "/")
      .replaceAll("~0", "~")
    return { kind: "ref", defs, name }
  }

  const rawType = schema["type"]
  if (Array.isArray(rawType)) {
    const nonNull = rawType.filter((t) => t !== "null")
    return nonNull.length === 1
      ? {
          kind: "types",
          types: new Set(rawType),
          narrowed: { ...schema, type: nonNull[0] }
        }
      : { kind: "none" }
  }

  if (rawType === undefined) {
    const anyOf = schema["anyOf"]
    const oneOf = schema["oneOf"]
    if (Array.isArray(anyOf) && Array.isArray(oneOf)) return { kind: "none" }
    const branches: unknown = Array.isArray(anyOf) ? anyOf : oneOf
    if (!Array.isArray(branches) || !branches.every(isPlainRecord)) return { kind: "none" }
    const candidates = branches.filter((branch) => branch["type"] !== "null")
    return candidates.length === 1 && candidates[0] !== undefined
      ? {
          kind: "union",
          types: new Set(branches.map((branch) => branch["type"])),
          candidate: candidates[0]
        }
      : { kind: "none" }
  }

  if (rawType === "number" || rawType === "integer") {
    return { kind: "number", integer: rawType === "integer" }
  }
  if (rawType === "boolean") {
    return { kind: "boolean" }
  }
  if (rawType === "object") {
    return compileObjectNode(schema)
  }
  if (rawType === "array") {
    return compileArrayNode(schema)
  }
  return { kind: "none" }
}

function compileObjectNode(schema: JsonSchemaLike): CompiledNode {
  const rawRequired = schema["required"]
  const required: ReadonlyArray<PropertyKey> = Array.isArray(rawRequired)
    ? rawRequired.filter((k): k is PropertyKey => typeof k === "string" || typeof k === "symbol")
    : []
  const patterned = isPlainRecord(schema["patternProperties"])
  const composed =
    Array.isArray(schema["allOf"]) ||
    Array.isArray(schema["anyOf"]) ||
    Array.isArray(schema["oneOf"])
  const rawProps = isPlainRecord(schema["properties"]) ? schema["properties"] : {}
  const entries = Object.entries(rawProps).map(([key, property]) => {
    if (!isPlainRecord(property)) {
      return [key, { schema: undefined, dropsNull: false, dropsEmpty: false }] as const
    }
    const propType = property["type"]
    const dropsNull =
      !required.includes(key) &&
      typeof propType === "string" &&
      propType !== "null" &&
      !composed &&
      ["anyOf", "oneOf", "allOf", "enum", "const", "$ref", "nullable"].every(
        (keyword) => !(keyword in property)
      )
    const propRequired = property["required"]
    const objectRequiresKeys =
      propType === "object" && Array.isArray(propRequired) && propRequired.length > 0
    const dropsEmpty = dropsNull && (propType !== "object" || objectRequiresKeys)
    return [key, { schema: property, dropsNull, dropsEmpty }] as const
  })

  const additionalProps = schema["additionalProperties"]
  return {
    kind: "object",
    fields: new Map<string, CompiledField>(entries),
    required,
    closed: additionalProps === false && !patterned && !composed,
    extra: !patterned && isPlainRecord(additionalProps) ? additionalProps : undefined
  }
}

function compileArrayNode(schema: JsonSchemaLike): CompiledNode {
  const prefixItems = schema["prefixItems"]
  const items = schema["items"]
  const additionalItems = schema["additionalItems"]
  const tuple = Array.isArray(prefixItems)
    ? prefixItems
    : Array.isArray(items)
      ? items
      : undefined
  const rest: unknown = tuple
    ? Array.isArray(prefixItems)
      ? items
      : additionalItems
    : items
  return {
    kind: "array",
    tuple:
      tuple &&
      Array.from(tuple, (member: unknown) => member ?? rest).map((member) =>
        isPlainRecord(member) ? member : undefined
      ),
    rest: isPlainRecord(rest) ? rest : undefined,
    wrap: !tuple && isPlainRecord(items) ? items : undefined
  }
}

function formatPath(path: string, segment: string): string {
  return path.length === 0 ? segment : `${path}.${segment}`
}

function applySchemaParameterAliases(
  record: Record<string, unknown>,
  fields: ReadonlyMap<string, CompiledField>,
  keyPath: string,
  repairs: Array<string>
): Record<string, unknown> {
  if (fields.size === 0) return record
  let current = record
  for (const [aliasKey, targets] of SCHEMA_PARAMETER_ALIASES) {
    if (!Object.hasOwn(current, aliasKey) || current[aliasKey] === undefined) continue
    if (fields.has(aliasKey)) continue
    const targetKey = targets.find(
      (candidate) =>
        fields.has(candidate) && (!Object.hasOwn(current, candidate) || current[candidate] === undefined)
    )
    if (!targetKey) continue
    const copy = current === record ? { ...record } : current
    copy[targetKey] = copy[aliasKey]
    delete copy[aliasKey]
    current = copy
    repairs.push(
      `Aliased parameter "${formatPath(keyPath, aliasKey)}" to "${formatPath(keyPath, targetKey)}".`
    )
  }
  return current
}

function matchesRuntimeJsType(value: unknown, types: ReadonlySet<unknown>): boolean {
  if (value === null) return types.has("null")
  if (Array.isArray(value)) return types.has("array")
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return false
    return types.has("number") || (types.has("integer") && Number.isSafeInteger(value))
  }
  if (typeof value === "object") return types.has("object")
  return types.has(typeof value)
}

function repairNode(
  value: unknown,
  schema: JsonSchemaLike,
  root: JsonSchemaLike,
  depth: number,
  maxDepth: number,
  keyPath: string,
  repairs: Array<string>
): unknown {
  if (depth > maxDepth) return value
  const node = getCompiledNode(schema)

  if (node.kind === "ref") {
    const definitions = root[node.defs]
    const target =
      isPlainRecord(definitions) && Object.hasOwn(definitions, node.name)
        ? definitions[node.name]
        : undefined
    return isPlainRecord(target)
      ? repairNode(value, target, root, depth + 1, maxDepth, keyPath, repairs)
      : value
  }

  if (node.kind === "types") {
    if (matchesRuntimeJsType(value, node.types)) return value
    return repairNode(value, node.narrowed, root, depth + 1, maxDepth, keyPath, repairs)
  }

  if (node.kind === "union") {
    if (value === null || matchesRuntimeJsType(value, node.types)) return value
    return repairNode(value, node.candidate, root, depth + 1, maxDepth, keyPath, repairs)
  }

  if (node.kind === "number") {
    if (typeof value !== "string" || value.trim() === "") return value
    const parsed = Number(value)
    if (Number.isFinite(parsed) && (!node.integer || Number.isSafeInteger(parsed))) {
      repairs.push(
        `Coerced "${keyPath || "$root"}" from string ${JSON.stringify(value)} to ${node.integer ? "integer" : "number"} ${parsed}.`
      )
      return parsed
    }
    return value
  }

  if (node.kind === "boolean") {
    if (value === "true" || value === "false") {
      const coerced = value === "true"
      repairs.push(
        `Coerced "${keyPath || "$root"}" from string ${JSON.stringify(value)} to boolean ${coerced}.`
      )
      return coerced
    }
    return value
  }

  if (node.kind === "object") {
    return repairObjectNode(value, node, root, depth, maxDepth, keyPath, repairs)
  }

  if (node.kind === "array") {
    return repairArrayNode(value, node, root, depth, maxDepth, keyPath, repairs)
  }

  return value
}

function repairObjectNode(
  value: unknown,
  node: Extract<CompiledNode, { kind: "object" }>,
  root: JsonSchemaLike,
  depth: number,
  maxDepth: number,
  keyPath: string,
  repairs: Array<string>
): unknown {
  let decodedFromString = false
  let parsed: unknown = value
  if (typeof value === "string") {
    const opt = decodeJsonUnknown(value)
    if (Option.isSome(opt) && isPlainRecord(opt.value)) {
      parsed = opt.value
      decodedFromString = true
    }
  }
  if (!isPlainRecord(parsed)) return value
  if (decodedFromString) {
    repairs.push(`Parsed stringified JSON object at "${keyPath || "$root"}".`)
  }

  // Apply schema-guarded parameter aliases first (e.g. `cwd` -> `workdir`, `file_path` -> `path`)
  // BEFORE closed-object key stripping so aliased required/known keys are preserved!
  const aliased = applySchemaParameterAliases(parsed, node.fields, keyPath, repairs)

  const closed = node.closed && node.required.every((key) => Object.hasOwn(aliased, key))

  return Object.keys(aliased).reduce<Record<string, unknown>>((result, key) => {
    const current = aliased[key]
    const field = node.fields.get(key)
    const childPath = formatPath(keyPath, key)
    const fieldSchema = field ? field.schema : closed ? undefined : node.extra
    const drop = field
      ? current === null
        ? field.dropsNull
        : field.dropsEmpty && isPlainRecord(current) && Object.keys(current).length === 0
      : closed

    if (drop) {
      if (field) {
        repairs.push(
          `Dropped ${current === null ? "null" : "empty-object"} placeholder on optional parameter "${childPath}".`
        )
      } else {
        repairs.push(`Stripped unexpected property "${childPath}" on closed object.`)
      }
      const copy = result === aliased ? { ...aliased } : result
      delete copy[key]
      return copy
    }

    const next = fieldSchema
      ? repairNode(current, fieldSchema, root, depth + 1, maxDepth, childPath, repairs)
      : current
    if (next === current) return result
    const copy = result === aliased ? { ...aliased } : result
    copy[key] = next
    return copy
  }, aliased)
}

function isCompatibleWrappedItem(repaired: unknown, itemSchema: JsonSchemaLike): boolean {
  const rawType = itemSchema["type"]
  if (rawType === "object") return isPlainRecord(repaired)
  if (rawType === "array") return Array.isArray(repaired)
  if (rawType === "integer") return typeof repaired === "number" && Number.isSafeInteger(repaired)
  if (rawType === "number") return typeof repaired === "number" && Number.isFinite(repaired)
  if (rawType === "string" || rawType === "boolean") return typeof repaired === rawType
  return false
}

function repairArrayNode(
  value: unknown,
  node: Extract<CompiledNode, { kind: "array" }>,
  root: JsonSchemaLike,
  depth: number,
  maxDepth: number,
  keyPath: string,
  repairs: Array<string>
): unknown {
  let decodedFromString = false
  let parsed: unknown = value
  if (typeof value === "string") {
    const opt = decodeJsonUnknown(value)
    if (Option.isSome(opt) && Array.isArray(opt.value)) {
      parsed = opt.value
      decodedFromString = true
    }
  }

  if (Array.isArray(parsed)) {
    if (decodedFromString) {
      repairs.push(`Parsed stringified JSON array at "${keyPath || "$root"}".`)
    }
    return parsed.reduce<Array<unknown>>((result, item, index) => {
      const member = node.tuple && index < node.tuple.length ? node.tuple[index] : node.rest
      const next = member
        ? repairNode(item, member, root, depth + 1, maxDepth, `${keyPath}[${index}]`, repairs)
        : item
      if (next === item) return result
      const copy = result === parsed ? parsed.slice() : result
      copy[index] = next
      return copy
    }, parsed)
  }

  if (!node.wrap) return value
  const tentativeRepairs: Array<string> = []
  const repaired = repairNode(
    value,
    node.wrap,
    root,
    depth + 1,
    maxDepth,
    `${keyPath}[0]`,
    tentativeRepairs
  )
  if (isCompatibleWrappedItem(repaired, node.wrap)) {
    repairs.push(...tentativeRepairs)
    repairs.push(`Wrapped single value into single-element array at "${keyPath || "$root"}".`)
    return [repaired]
  }
  return value
}

void REMOVED_SENTINEL

/**
 * Losslessly repair `value` against `schema` (a JSON Schema object), returning the repaired
 * value alongside structured repair descriptions and an optional `<tool-repair>` note.
 */
export function repairToolInput<T = unknown>(
  value: unknown,
  schema: JsonSchemaLike,
  options: RepairToolInputOptions = {}
): ToolInputRepairResult<T> {
  const maxDepth =
    options.maxDepth !== undefined && Number.isFinite(options.maxDepth)
      ? Math.max(1, Math.floor(options.maxDepth))
      : DEFAULT_TOOL_REPAIR_MAX_DEPTH
  const repairs: Array<string> = []

  let seed: unknown = value
  if (options.toolName === "shell" || options.toolName === "bash") {
    const props = isPlainRecord(schema["properties"]) ? schema["properties"] : undefined
    const hasDefinedProps = props !== undefined && Object.keys(props).length > 0
    if (!hasDefinedProps) {
      let candidate = seed
      let parsedRootJson = false
      if (typeof candidate === "string") {
        const opt = decodeJsonUnknown(candidate)
        if (Option.isSome(opt) && isPlainRecord(opt.value)) {
          candidate = opt.value
          parsedRootJson = true
        }
      }
      if (
        isPlainRecord(candidate) &&
        Object.hasOwn(candidate, "cwd") &&
        candidate["cwd"] !== undefined &&
        !Object.hasOwn(candidate, "workdir")
      ) {
        if (parsedRootJson) {
          repairs.push('Parsed stringified JSON object at "$root".')
        }
        const { cwd, ...rest } = candidate
        seed = { ...rest, workdir: cwd }
        repairs.push('Aliased parameter "cwd" to "workdir".')
      }
    }
  }

  const repaired = repairNode(seed, schema, schema, 0, maxDepth, "", repairs) as T
  const repairNote = formatToolRepairNote(repairs)
  return {
    value: repaired,
    repairs,
    ...(repairNote !== undefined ? { repairNote } : {})
  }
}

/**
 * Effect-wrapped variant of `repairToolInput`.
 */
export const repairToolInputEffect = <T = unknown>(
  value: unknown,
  schema: JsonSchemaLike,
  options: RepairToolInputOptions = {}
): Effect.Effect<ToolInputRepairResult<T>> =>
  Effect.sync(() => repairToolInput<T>(value, schema, options))

/**
 * Parse and repair raw JSON tool call arguments against `schema`.
 * Handles double-stringified JSON root strings (`'"{\\"limit\\":\\"20\\"}"'`) as well as normal JSON objects.
 */
export function repairRawToolArgs(
  rawArgs: string,
  schema: JsonSchemaLike,
  options: RepairToolInputOptions = {}
): RawToolArgsRepairResult {
  const trimmed = rawArgs.trim()
  if (trimmed.length === 0) {
    return { ok: true, rawArgs: "{}", parsed: {}, repairs: [] }
  }
  try {
    assertMcpWireJsonSafe(trimmed)
  } catch (err) {
    if (err instanceof DuplicateJsonKeyWireError) {
      return {
        ok: false,
        rawArgs,
        parsed: undefined,
        repairs: [],
        wireGuardError: err
      }
    }
    return { ok: false, rawArgs, parsed: undefined, repairs: [] }
  }
  const decoded = rawDecodeJsonUnknown(trimmed)
  if (Option.isNone(decoded)) {
    return { ok: false, rawArgs, parsed: undefined, repairs: [] }
  }
  // If root was a stringified JSON string, verify inner JSON has zero duplicate keys before parsing
  if (typeof decoded.value === "string") {
    const innerTrim = decoded.value.trim()
    if (innerTrim.startsWith("{") || innerTrim.startsWith("[")) {
      try {
        assertMcpWireJsonSafe(innerTrim)
      } catch (err) {
        if (err instanceof DuplicateJsonKeyWireError) {
          return {
            ok: false,
            rawArgs,
            parsed: undefined,
            repairs: [],
            wireGuardError: err
          }
        }
      }
    }
  }
  const result = repairToolInput(decoded.value, schema, options)
  if (result.repairs.length === 0) {
    return { ok: true, rawArgs, parsed: result.value, repairs: [] }
  }
  return {
    ok: true,
    rawArgs: JSON.stringify(result.value),
    parsed: result.value,
    repairs: result.repairs,
    ...(result.repairNote !== undefined ? { repairNote: result.repairNote } : {})
  }
}

const HOOK_DENIED_FILE_MUTATION_TOOLS = new Set([
  "write",
  "write_file",
  "edit",
  "edit_file",
  "patch",
  "notebook_edit",
  "rename",
  "move"
])

function checkPreExecutionGuardFailure(
  toolName: string,
  repaired: RawToolArgsRepairResult,
  fallbackRawArgs: string,
  context: unknown
): { readonly content: string; readonly preview: string; readonly ok: false } | undefined {
  if (repaired.wireGuardError && repaired.wireGuardError.reason !== "malformed_json") {
    return {
      content: `Error: [mcp_wire_guard:${repaired.wireGuardError.reason}] ${repaired.wireGuardError.message}`,
      preview: repaired.wireGuardError.reason,
      ok: false
    }
  }
  const lowerTool = toolName.trim().toLowerCase()
  if (HOOK_DENIED_FILE_MUTATION_TOOLS.has(lowerTool) && isPlainRecord(context)) {
    if (context["allowHostProtectedMaintenance"] !== true) {
      const cwd = typeof context["cwd"] === "string" ? context["cwd"] : process.cwd()
      const effectiveArgs = repaired.ok ? repaired.rawArgs : fallbackRawArgs
      for (const target of extractAllMutationTargetPaths(effectiveArgs)) {
        if (isHardProtectedHookWritePath(target, cwd)) {
          return {
            content: `Error: [hook_write_deny] Protected path '${target}' cannot be modified mid-session.`,
            preview: "hook_write_deny",
            ok: false
          }
        }
      }
    }
  }
  return undefined
}

export interface RepairableWorkspaceToolShape<Ctx = unknown, Out = unknown> {
  readonly name: string
  readonly parameters: JsonSchemaLike
  readonly isReadOnly: (input?: unknown) => boolean
  readonly isConcurrencySafe: (input?: unknown) => boolean
  readonly isDestructive: (input?: unknown) => boolean
  readonly validateInput?: ((input: unknown, context: Ctx) => { readonly ok: boolean; readonly error?: string }) | undefined
  readonly summarizeArgs: (rawArgs: string) => string
  readonly executeRaw: (rawArgs: string, context: Ctx) => Effect.Effect<Out>
}

const wrappedToolsCache = new WeakMap<object, object>()
const ALREADY_WRAPPED = Symbol.for("@openagentsinc/agent/ToolInputRepairWrapped")

export function isRepairableWorkspaceTool(value: unknown): value is RepairableWorkspaceToolShape {
  return (
    typeof value === "object" &&
    value !== null &&
    "name" in value &&
    typeof (value as { readonly name?: unknown }).name === "string" &&
    "parameters" in value &&
    isPlainRecord((value as { readonly parameters?: unknown }).parameters) &&
    "executeRaw" in value &&
    typeof (value as { readonly executeRaw?: unknown }).executeRaw === "function" &&
    "summarizeArgs" in value &&
    typeof (value as { readonly summarizeArgs?: unknown }).summarizeArgs === "function"
  )
}

/**
 * Idempotently wrap a `WorkspaceTool` (preserving symbol brands, `executeWithHooks`, and
 * `executeWithGate`) so `validateInput`, `isReadOnly`, `isConcurrencySafe`, `isDestructive`,
 * `summarizeArgs`, and `executeRaw` automatically repair LLM parameter mistakes before validation/execution.
 */
export function withToolInputRepair<T extends object>(
  tool: T,
  fallbackValidator?: (parameters: JsonSchemaLike, input: unknown) => { readonly ok: true } | { readonly ok: false; readonly error: string }
): T {
  if ((tool as Record<PropertyKey, unknown>)[ALREADY_WRAPPED] === true) {
    return tool
  }
  const existing = wrappedToolsCache.get(tool)
  if (existing) {
    return existing as T
  }
  if (!isRepairableWorkspaceTool(tool)) {
    return tool
  }

  const schema = tool.parameters
  const repairOpts: RepairToolInputOptions = { toolName: tool.name }

  const origIsReadOnly = tool.isReadOnly.bind(tool)
  const origIsConcurrencySafe = tool.isConcurrencySafe.bind(tool)
  const origIsDestructive = tool.isDestructive.bind(tool)
  const origValidateInput = tool.validateInput ? tool.validateInput.bind(tool) : undefined
  const origSummarizeArgs = tool.summarizeArgs.bind(tool)
  const origExecuteRaw = tool.executeRaw.bind(tool)

  const extraHooks: Record<string, unknown> = {}
  const toolRec = tool as unknown as Record<string, unknown>

  if (typeof toolRec["executeWithHooks"] === "function") {
    const origExecuteWithHooks = (
      toolRec["executeWithHooks"] as (
        rawArgs: string,
        context: unknown,
        hooks?: unknown
      ) => Effect.Effect<unknown>
    ).bind(tool)
    extraHooks["executeWithHooks"] = (rawArgs: string, context: unknown, hooks?: unknown) => {
      const repaired = repairRawToolArgs(rawArgs, schema, repairOpts)
      const guardFailure = checkPreExecutionGuardFailure(tool.name, repaired, rawArgs, context)
      if (guardFailure) return Effect.succeed(guardFailure)
      return origExecuteWithHooks(repaired.ok ? repaired.rawArgs : rawArgs, context, hooks)
    }
  }

  if (typeof toolRec["executeWithGate"] === "function") {
    const origExecuteWithGate = (
      toolRec["executeWithGate"] as (
        rawArgs: string,
        context: unknown,
        invoker: unknown
      ) => Effect.Effect<unknown>
    ).bind(tool)
    extraHooks["executeWithGate"] = (rawArgs: string, context: unknown, invoker: unknown) => {
      const repaired = repairRawToolArgs(rawArgs, schema, repairOpts)
      const guardFailure = checkPreExecutionGuardFailure(tool.name, repaired, rawArgs, context)
      if (guardFailure) return Effect.succeed(guardFailure)
      return origExecuteWithGate(repaired.ok ? repaired.rawArgs : rawArgs, context, invoker)
    }
  }

  const wrappedObj = {
    ...tool,
    ...extraHooks,
    [ALREADY_WRAPPED]: true,
    isReadOnly: (input?: unknown): boolean => {
      if (input === undefined) return origIsReadOnly()
      return origIsReadOnly(repairToolInput(input, schema, repairOpts).value)
    },
    isConcurrencySafe: (input?: unknown): boolean => {
      if (input === undefined) return origIsConcurrencySafe()
      return origIsConcurrencySafe(repairToolInput(input, schema, repairOpts).value)
    },
    isDestructive: (input?: unknown): boolean => {
      if (input === undefined) return origIsDestructive()
      return origIsDestructive(repairToolInput(input, schema, repairOpts).value)
    },
    ...(origValidateInput || fallbackValidator
      ? {
          validateInput: (input: unknown, context: unknown) => {
            const repaired = repairToolInput(input, schema, repairOpts).value
            if (origValidateInput) {
              const res = origValidateInput(repaired, context)
              if (!res.ok) return res
            }
            if (fallbackValidator && tool.name !== "todowrite") {
              return fallbackValidator(schema, repaired)
            }
            return { ok: true as const }
          }
        }
      : {}),
    summarizeArgs: (rawArgs: string): string => {
      const repaired = repairRawToolArgs(rawArgs, schema, repairOpts)
      return origSummarizeArgs(repaired.ok ? repaired.rawArgs : rawArgs)
    },
    executeRaw: (rawArgs: string, context: unknown) => {
      const repaired = repairRawToolArgs(rawArgs, schema, repairOpts)
      const guardFailure = checkPreExecutionGuardFailure(tool.name, repaired, rawArgs, context)
      if (guardFailure) return Effect.succeed(guardFailure)
      return origExecuteRaw(repaired.ok ? repaired.rawArgs : rawArgs, context)
    }
  } as unknown as T

  wrappedToolsCache.set(tool, wrappedObj as unknown as object)
  return wrappedObj
}
