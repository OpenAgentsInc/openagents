/**
 * `$defs`-free inline JSON Schema compiler (`#14924` / `VAI-04`).
 *
 * Local GBNF/XGrammar constrained decoders (llama.cpp, vLLM, SGLang, Psionic Metal/CUDA)
 * and strict tool-calling endpoints frequently reject or degrade on non-recursive `$defs` /
 * `definitions` + `$ref` indirection emitted by `Schema.toJsonSchemaDocument(...)` whenever
 * Effect `Schema` brands, annotations, or shared sub-structs are reused across fields.
 *
 * `inlineNonRecursiveJsonSchemaDefs` expands all non-cyclic `#/$defs/<key>` and
 * `#/definitions/<key>` references inline and strips unused `$defs` / `definitions` blocks,
 * while preserving genuine self-recursive or mutually-recursive `$ref` cycles intact.
 */

export interface InlineJsonSchemaOptions {
  /**
   * When `true`, adds `additionalProperties: false` to any object schema node that does
   * not already specify `additionalProperties`.
   */
  readonly enforceClosedObjects?: boolean | undefined
}

type DefBucketName = "$defs" | "definitions"

interface ParsedLocalDefRef {
  readonly bucket: DefBucketName
  readonly key: string
  readonly id: string
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function unescapeJsonPointerToken(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~")
}

function parseLocalDefRef(ref: string): ParsedLocalDefRef | undefined {
  if (ref.startsWith("#/$defs/")) {
    const rawKey = ref.slice("#/$defs/".length)
    if (rawKey.length === 0 || rawKey.includes("/")) return undefined
    const key = unescapeJsonPointerToken(rawKey)
    return { bucket: "$defs", key, id: `$defs:${key}` }
  }
  if (ref.startsWith("#/definitions/")) {
    const rawKey = ref.slice("#/definitions/".length)
    if (rawKey.length === 0 || rawKey.includes("/")) return undefined
    const key = unescapeJsonPointerToken(rawKey)
    return { bucket: "definitions", key, id: `definitions:${key}` }
  }
  return undefined
}

const SCHEMA_MAP_KEYWORDS = new Set([
  "properties",
  "patternProperties",
  "dependentSchemas"
])

const SCHEMA_ARRAY_KEYWORDS = new Set([
  "allOf",
  "anyOf",
  "oneOf",
  "prefixItems"
])

const SCHEMA_SINGLE_KEYWORDS = new Set([
  "not",
  "if",
  "then",
  "else",
  "propertyNames",
  "contains",
  "additionalItems"
])

const SCHEMA_BOOL_OR_NODE_KEYWORDS = new Set([
  "additionalProperties",
  "unevaluatedProperties",
  "unevaluatedItems"
])

function collectSchemaRefIds(node: unknown, out: Set<string>): void {
  if (!isPlainObject(node)) return

  if (typeof node.$ref === "string") {
    const parsed = parseLocalDefRef(node.$ref)
    if (parsed !== undefined) {
      out.add(parsed.id)
    }
  }

  for (const [k, v] of Object.entries(node)) {
    if (k === "$defs" || k === "definitions" || k === "enum" || k === "const" || k === "examples" || k === "default") {
      continue
    }
    if (SCHEMA_MAP_KEYWORDS.has(k) && isPlainObject(v)) {
      for (const propSchema of Object.values(v)) {
        collectSchemaRefIds(propSchema, out)
      }
    } else if (SCHEMA_ARRAY_KEYWORDS.has(k) && Array.isArray(v)) {
      for (const item of v) {
        collectSchemaRefIds(item, out)
      }
    } else if (k === "items") {
      if (Array.isArray(v)) {
        for (const item of v) collectSchemaRefIds(item, out)
      } else {
        collectSchemaRefIds(v, out)
      }
    } else if (SCHEMA_SINGLE_KEYWORDS.has(k)) {
      collectSchemaRefIds(v, out)
    } else if (SCHEMA_BOOL_OR_NODE_KEYWORDS.has(k) && isPlainObject(v)) {
      collectSchemaRefIds(v, out)
    }
  }
}

function findCyclicDefIds(
  buckets: Readonly<Record<DefBucketName, Readonly<Record<string, unknown>>>>
): ReadonlySet<string> {
  const adjacency = new Map<string, Set<string>>()

  for (const bucket of ["$defs", "definitions"] as const) {
    const map = buckets[bucket]
    for (const [key, defSchema] of Object.entries(map)) {
      const id = `${bucket}:${key}`
      const refs = new Set<string>()
      collectSchemaRefIds(defSchema, refs)
      adjacency.set(id, refs)
    }
  }

  const cyclic = new Set<string>()
  for (const startId of adjacency.keys()) {
    const visited = new Set<string>()
    const queue: Array<string> = [...(adjacency.get(startId) ?? [])]
    while (queue.length > 0) {
      const curr = queue.shift()!
      if (curr === startId) {
        cyclic.add(startId)
        break
      }
      if (visited.has(curr)) continue
      visited.add(curr)
      const next = adjacency.get(curr)
      if (next !== undefined) {
        for (const n of next) {
          if (!visited.has(n)) queue.push(n)
        }
      }
    }
  }

  return cyclic
}

function maybeCloseObjectNode(
  node: Record<string, unknown>,
  enforceClosedObjects: boolean
): Record<string, unknown> {
  if (!enforceClosedObjects) return node
  const isObjectType =
    node.type === "object" ||
    (node.type === undefined && isPlainObject(node.properties))
  if (!isObjectType || Object.hasOwn(node, "additionalProperties")) {
    return node
  }
  return {
    ...node,
    additionalProperties: false
  }
}

/**
 * Inline all non-recursive `#/$defs/<key>` and `#/definitions/<key>` references in a JSON Schema
 * document and strip unused `$defs` / `definitions` containers.
 *
 * Cyclic definitions (direct `A -> A` or mutual `A -> B -> A`) remain in `$defs` / `definitions`
 * with their `$ref` pointers preserved so recursive AST/tree tool schemas never infinite-loop.
 */
export function inlineNonRecursiveJsonSchemaDefs<T extends Record<string, unknown>>(
  schema: T,
  options?: InlineJsonSchemaOptions
): T {
  if (!isPlainObject(schema)) {
    return schema
  }

  const enforceClosedObjects = options?.enforceClosedObjects === true
  const rawDefs = Object.hasOwn(schema, "$defs") && isPlainObject(schema.$defs) ? schema.$defs : {}
  const rawDefinitions =
    Object.hasOwn(schema, "definitions") && isPlainObject(schema.definitions)
      ? schema.definitions
      : {}

  const buckets: Record<DefBucketName, Readonly<Record<string, unknown>>> = {
    $defs: rawDefs,
    definitions: rawDefinitions
  }
  const cyclicIds = findCyclicDefIds(buckets)
  const retainedIds = new Set<string>()

  const lookupDef = (parsed: ParsedLocalDefRef): unknown => {
    const bucketObj = buckets[parsed.bucket]
    return Object.hasOwn(bucketObj, parsed.key) ? bucketObj[parsed.key] : undefined
  }

  const transformSubfields = (
    obj: Record<string, unknown>,
    activeStack: ReadonlySet<string>
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(obj)) {
      if (k === "$defs" || k === "definitions") {
        continue
      }
      if (k === "enum" || k === "const" || k === "examples" || k === "default" || k === "required") {
        out[k] = v
        continue
      }
      if (SCHEMA_MAP_KEYWORDS.has(k) && isPlainObject(v)) {
        const mapped: Record<string, unknown> = {}
        for (const [propName, propSchema] of Object.entries(v)) {
          mapped[propName] = transformNode(propSchema, activeStack)
        }
        out[k] = mapped
      } else if (SCHEMA_ARRAY_KEYWORDS.has(k) && Array.isArray(v)) {
        out[k] = v.map((item) => transformNode(item, activeStack))
      } else if (k === "items") {
        out[k] = Array.isArray(v)
          ? v.map((item) => transformNode(item, activeStack))
          : transformNode(v, activeStack)
      } else if (SCHEMA_SINGLE_KEYWORDS.has(k)) {
        out[k] = transformNode(v, activeStack)
      } else if (SCHEMA_BOOL_OR_NODE_KEYWORDS.has(k) && isPlainObject(v)) {
        out[k] = transformNode(v, activeStack)
      } else {
        out[k] = v
      }
    }
    return maybeCloseObjectNode(out, enforceClosedObjects)
  }

  const transformNode = (node: unknown, activeStack: ReadonlySet<string>): unknown => {
    if (!isPlainObject(node)) {
      return node
    }

    if (typeof node.$ref === "string") {
      const parsed = parseLocalDefRef(node.$ref)
      if (parsed !== undefined) {
        const target = lookupDef(parsed)
        if (target !== undefined) {
          if (cyclicIds.has(parsed.id) || activeStack.has(parsed.id)) {
            retainedIds.add(parsed.id)
            const { $ref, ...siblings } = node
            const transformedSiblings = transformSubfields(siblings, activeStack)
            return { $ref, ...transformedSiblings }
          }

          const nextStack = new Set(activeStack)
          nextStack.add(parsed.id)
          const expanded = transformNode(target, nextStack)
          const { $ref: _droppedRef, ...siblings } = node
          if (Object.keys(siblings).length === 0 || !isPlainObject(expanded)) {
            return expanded
          }
          const transformedSiblings = transformSubfields(siblings, activeStack)
          return maybeCloseObjectNode(
            {
              ...expanded,
              ...transformedSiblings
            },
            enforceClosedObjects
          )
        }
      }
    }

    return transformSubfields(node, activeStack)
  }

  const transformedRoot = transformNode(schema, new Set()) as Record<string, unknown>

  // Transform any retained cyclic definitions (and transitively retain any cyclic defs they reference)
  const processedRetained = new Set<string>()
  const retainedDefsOut: Record<string, unknown> = {}
  const retainedDefinitionsOut: Record<string, unknown> = {}

  let changed = true
  while (changed) {
    changed = false
    for (const id of [...retainedIds]) {
      if (processedRetained.has(id)) continue
      processedRetained.add(id)
      changed = true
      const sepIdx = id.indexOf(":")
      const bucket = id.slice(0, sepIdx) as DefBucketName
      const key = id.slice(sepIdx + 1)
      const bucketObj = buckets[bucket]
      if (!Object.hasOwn(bucketObj, key)) continue
      const selfStack = new Set<string>([id])
      const rewrittenDef = transformNode(bucketObj[key], selfStack)
      if (bucket === "$defs") {
        retainedDefsOut[key] = rewrittenDef
      } else {
        retainedDefinitionsOut[key] = rewrittenDef
      }
    }
  }

  const finalDoc: Record<string, unknown> = { ...transformedRoot }
  if (Object.keys(retainedDefsOut).length > 0) {
    finalDoc.$defs = retainedDefsOut
  }
  if (Object.keys(retainedDefinitionsOut).length > 0) {
    finalDoc.definitions = retainedDefinitionsOut
  }

  return finalDoc as T
}
