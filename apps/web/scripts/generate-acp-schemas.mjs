#!/usr/bin/env node
/**
 * Deterministic zero-dependency ACP v1 + v2 Effect v4 Schema code generator.
 *
 * Reads vendored official ACP JSON Schemas from `src/acp/schemas/{v1,v2}/`
 * (or `--upstream <dir>`) and emits:
 *   - `src/acp/_generated/meta.gen.ts`
 *   - `src/acp/_generated/schema-v1.gen.ts`
 *   - `src/acp/_generated/schema-v2.gen.ts`
 *
 * Generated TypeScript complies with:
 *   - `"strict": true`
 *   - `"exactOptionalPropertyTypes": true`
 *   - `"verbatimModuleSyntax": true`
 *   - `"erasableSyntaxOnly": true`
 *   - `node --experimental-strip-types`
 */
import fs from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..")
const DEFAULT_SCHEMA_ROOT = path.join(REPO_ROOT, "src", "acp", "schemas")
const OUTPUT_DIR = path.resolve(REPO_ROOT, "..", "..", "packages", "effect-acp", "src", "_generated")

// Keywords whose values are literal JSON data rather than nested JSON Schemas.
const DATA_KEYWORDS = new Set([
  "const",
  "default",
  "enum",
  "examples",
  "required",
  "description",
  "title",
  "$comment",
  "format",
  "contentEncoding"
])

const isPlainObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isAnnotationKey = (key) =>
  key === "description" ||
  key === "title" ||
  key === "$comment" ||
  key === "default" ||
  key === "examples" ||
  key === "discriminator" ||
  key.startsWith("x-")

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const formatPropKey = (key) =>
  /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key)

const sortedObject = (obj) =>
  Object.fromEntries(
    Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  )

const mapSubschemas = (schema, transform) => {
  const out = {}
  for (const [key, val] of Object.entries(schema)) {
    if (DATA_KEYWORDS.has(key) || key.startsWith("x-")) {
      out[key] = val
    } else if (key === "properties" && isPlainObject(val)) {
      const mappedProps = {}
      for (const [propName, propSchema] of Object.entries(val)) {
        mappedProps[propName] = transform(propSchema)
      }
      out[key] = mappedProps
    } else if (key === "additionalProperties" || key === "unevaluatedProperties") {
      out[key] = typeof val === "boolean" ? val : transform(val)
    } else if (Array.isArray(val)) {
      out[key] = val.map(transform)
    } else if (isPlainObject(val)) {
      out[key] = transform(val)
    } else {
      out[key] = val
    }
  }
  return out
}

const extractNotExclusions = (notSchema) => {
  if (!isPlainObject(notSchema)) return null
  const branches = Array.isArray(notSchema.anyOf)
    ? notSchema.anyOf
    : Array.isArray(notSchema.oneOf)
      ? notSchema.oneOf
      : [notSchema]

  const pairs = []
  for (const branch of branches) {
    if (!isPlainObject(branch) || !isPlainObject(branch.properties)) return null
    const entries = Object.entries(branch.properties)
    if (entries.length !== 1) return null
    const [key, propSchema] = entries[0]
    if (!isPlainObject(propSchema) || typeof propSchema.const !== "string") return null
    pairs.push({ key, value: propSchema.const })
  }
  if (pairs.length === 0) return null
  const discriminator = pairs[0].key
  if (pairs.some((p) => p.key !== discriminator)) return null
  return { discriminator, values: pairs.map((p) => p.value) }
}

const normalizeKeywords = (node) => {
  if (Array.isArray(node)) return node.map(normalizeKeywords)
  if (!isPlainObject(node)) return node

  const normalized = mapSubschemas(node, normalizeKeywords)

  // Convert `unevaluatedProperties: true` to `additionalProperties: true`
  if (normalized.unevaluatedProperties !== undefined) {
    if (normalized.unevaluatedProperties === true) {
      normalized.additionalProperties = true
    }
    delete normalized.unevaluatedProperties
  }

  // Convert `not` discriminator exclusions into regex negative-lookahead patterns
  if (normalized.not !== undefined) {
    const excl = extractNotExclusions(normalized.not)
    if (excl) {
      const props = isPlainObject(normalized.properties) ? { ...normalized.properties } : {}
      const existing = isPlainObject(props[excl.discriminator])
        ? props[excl.discriminator]
        : { type: "string" }
      const pattern = `^(?!(?:${excl.values.map(escapeRegex).join("|")})$)[\\s\\S]*$`
      props[excl.discriminator] = {
        ...existing,
        type: existing.type ?? "string",
        pattern
      }
      normalized.properties = props
    }
    delete normalized.not
  }

  // Convert `oneOf` to `anyOf` for uniform union emission
  if (Array.isArray(normalized.oneOf)) {
    normalized.anyOf = normalized.anyOf
      ? [...normalized.anyOf, ...normalized.oneOf]
      : normalized.oneOf
    delete normalized.oneOf
  }

  // Normalize nullable JSON Schema type arrays like `["string", "null"]`
  if (Array.isArray(normalized.type)) {
    const types = normalized.type.filter((t) => typeof t === "string")
    const hasNull = types.includes("null")
    const nonNull = types.filter((t) => t !== "null")
    if (hasNull && nonNull.length === 1) {
      const rest = {}
      for (const [k, v] of Object.entries(normalized)) {
        if (k !== "type") rest[k] = v
      }
      return {
        anyOf: [{ ...rest, type: nonNull[0] }, { type: "null" }]
      }
    }
  }

  return normalized
}

const mergeObjectSchemas = (left, right, defs, depth) => {
  if (depth > 20) return { ...left, ...right }
  if (!isPlainObject(left) || !isPlainObject(right)) return right

  // Resolve right `$ref` when merging with non-annotation constraints
  if (typeof right.$ref === "string") {
    const leftKeys = Object.keys(left)
    if (leftKeys.every(isAnnotationKey)) {
      return { ...right, ...left }
    }
    const targetName = right.$ref.replace("#/$defs/", "")
    const target = defs[targetName]
    if (!target) {
      throw new Error(`Missing $defs target: ${right.$ref}`)
    }
    const resolved = flattenCompositions(normalizeKeywords(target), defs, depth + 1)
    return mergeObjectSchemas(left, resolved, defs, depth + 1)
  }

  if (typeof left.$ref === "string") {
    const rightKeys = Object.keys(right)
    if (rightKeys.every(isAnnotationKey)) {
      return { ...left, ...right }
    }
    const targetName = left.$ref.replace("#/$defs/", "")
    const target = defs[targetName]
    if (!target) {
      throw new Error(`Missing $defs target: ${left.$ref}`)
    }
    const resolved = flattenCompositions(normalizeKeywords(target), defs, depth + 1)
    return mergeObjectSchemas(resolved, right, defs, depth + 1)
  }

  // Distribute over unions
  if (Array.isArray(left.anyOf)) {
    return {
      anyOf: left.anyOf.map((branch) => mergeObjectSchemas(branch, right, defs, depth + 1))
    }
  }
  if (Array.isArray(right.anyOf)) {
    return {
      anyOf: right.anyOf.map((branch) => mergeObjectSchemas(left, branch, defs, depth + 1))
    }
  }

  const merged = { ...left, ...right }

  if (isPlainObject(left.properties) || isPlainObject(right.properties)) {
    const mergedProps = { ...(left.properties ?? {}) }
    for (const [k, rv] of Object.entries(right.properties ?? {})) {
      const lv = mergedProps[k]
      if (lv === undefined) {
        mergedProps[k] = rv
      } else if (isPlainObject(rv) && rv.const !== undefined) {
        mergedProps[k] = rv
      } else if (isPlainObject(lv) && lv.const !== undefined) {
        mergedProps[k] = lv
      } else if (isPlainObject(rv) && typeof rv.pattern === "string") {
        mergedProps[k] = rv
      } else if (isPlainObject(lv) && typeof lv.pattern === "string") {
        mergedProps[k] = lv
      } else {
        mergedProps[k] = rv
      }
    }
    merged.properties = mergedProps
  }

  if (Array.isArray(left.required) || Array.isArray(right.required)) {
    merged.required = [
      ...new Set([
        ...(Array.isArray(left.required) ? left.required : []),
        ...(Array.isArray(right.required) ? right.required : [])
      ])
    ]
  }

  if (left.additionalProperties === true || right.additionalProperties === true) {
    merged.additionalProperties = true
  }

  return merged
}

const flattenCompositions = (node, defs, depth = 0) => {
  if (Array.isArray(node)) return node.map((c) => flattenCompositions(c, defs, depth))
  if (!isPlainObject(node)) return node

  const mapped = mapSubschemas(node, (c) => flattenCompositions(c, defs, depth))
  const { allOf, anyOf, ...base } = mapped

  // Drop `if`/`then` conditional refinements at schema-AST level (base schema already covers all fields)
  delete base.if
  delete base.then
  delete base.else
  delete base.propertyNames

  let combined = base
  if (Array.isArray(allOf)) {
    for (const part of allOf) {
      combined = mergeObjectSchemas(combined, part, defs, depth)
    }
  }

  if (Array.isArray(anyOf)) {
    if (!Array.isArray(allOf) && Object.keys(base).every(isAnnotationKey)) {
      return { ...base, anyOf }
    }
    return mergeObjectSchemas(combined, { anyOf }, defs, depth)
  }

  return combined
}

const collectRefs = (node, out = new Set()) => {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, out)
    return out
  }
  if (!isPlainObject(node)) return out
  if (typeof node.$ref === "string" && node.$ref.startsWith("#/$defs/")) {
    out.add(node.$ref.slice("#/$defs/".length))
  }
  for (const [k, v] of Object.entries(node)) {
    if (DATA_KEYWORDS.has(k) || k.startsWith("x-")) continue
    if (k === "properties" && isPlainObject(v)) {
      for (const pv of Object.values(v)) collectRefs(pv, out)
    } else {
      collectRefs(v, out)
    }
  }
  return out
}

const topoSortDefs = (defsMap) => {
  const names = Object.keys(defsMap).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const deps = new Map()
  for (const name of names) {
    const refs = [...collectRefs(defsMap[name])].filter((r) => r !== name && r in defsMap).sort()
    deps.set(name, refs)
  }
  const visited = new Set()
  const order = []
  const visit = (name) => {
    if (visited.has(name)) return
    visited.add(name)
    for (const dep of deps.get(name) ?? []) {
      visit(dep)
    }
    order.push(name)
  }
  for (const name of names) visit(name)
  return order
}

const emitSchemaExpr = (node) => {
  if (node === true) return "Schema.Unknown"
  if (node === false) return "Schema.Never"
  if (!isPlainObject(node)) return "Schema.Unknown"

  if (typeof node.$ref === "string" && node.$ref.startsWith("#/$defs/")) {
    return node.$ref.slice("#/$defs/".length)
  }

  if (node.const !== undefined) {
    if (node.const === null) return "Schema.Null"
    if (
      typeof node.const === "string" ||
      typeof node.const === "number" ||
      typeof node.const === "boolean"
    ) {
      return `Schema.Literal(${JSON.stringify(node.const)})`
    }
    return "Schema.Unknown"
  }

  if (Array.isArray(node.enum) && node.enum.length > 0) {
    const allLiterals = node.enum.every(
      (v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean"
    )
    if (allLiterals) {
      return `Schema.Literals([${node.enum.map((v) => JSON.stringify(v)).join(", ")}])`
    }
  }

  if (Array.isArray(node.anyOf) && node.anyOf.length > 0) {
    // Check for `NullOr(X)`
    const nonNull = node.anyOf.filter(
      (b) => !(isPlainObject(b) && b.type === "null" && b.const === undefined)
    )
    const hasNull = nonNull.length !== node.anyOf.length
    if (hasNull && nonNull.length === 1) {
      return `Schema.NullOr(${emitSchemaExpr(nonNull[0])})`
    }

    // Collapse pure primitive literal unions into `Schema.Literals([...])`
    const allConstLiterals = node.anyOf.every(
      (b) =>
        isPlainObject(b) &&
        b.const !== undefined &&
        (typeof b.const === "string" ||
          typeof b.const === "number" ||
          typeof b.const === "boolean") &&
        b.properties === undefined
    )
    if (allConstLiterals) {
      const vals = [...new Set(node.anyOf.map((b) => b.const))]
      return vals.length === 1
        ? `Schema.Literal(${JSON.stringify(vals[0])})`
        : `Schema.Literals([${vals.map((v) => JSON.stringify(v)).join(", ")}])`
    }

    // Deduplicate identical emitted branch expressions (preserving order, keeping "other"/broad branches last)
    const emitted = []
    const seen = new Set()
    for (const branch of node.anyOf) {
      const expr = emitSchemaExpr(branch)
      if (!seen.has(expr)) {
        seen.add(expr)
        emitted.push(expr)
      }
    }
    if (emitted.length === 1) return emitted[0]
    return `Schema.Union([${emitted.join(", ")}])`
  }

  // Handle object schemas (explicit type === "object" OR has `properties`)
  if (node.type === "object" || isPlainObject(node.properties)) {
    const props = isPlainObject(node.properties) ? node.properties : null
    const required = new Set(Array.isArray(node.required) ? node.required : [])

    if (!props || Object.keys(props).length === 0) {
      if (isPlainObject(node.additionalProperties)) {
        return `Schema.Record(Schema.String, ${emitSchemaExpr(node.additionalProperties)})`
      }
      if (node.additionalProperties === true || node.additionalProperties === undefined) {
        return "Schema.Record(Schema.String, Schema.Unknown)"
      }
      return "Schema.Struct({})"
    }

    const fields = Object.entries(props).map(([propName, propSchema]) => {
      const fieldExpr = emitSchemaExpr(propSchema)
      const wrapped = required.has(propName)
        ? fieldExpr
        : `Schema.optionalKey(${fieldExpr})`
      return `${formatPropKey(propName)}: ${wrapped}`
    })

    const structExpr = `Schema.Struct({ ${fields.join(", ")} })`
    if (node.additionalProperties === true) {
      return `Schema.StructWithRest(${structExpr}, [Schema.Record(Schema.String, Schema.Unknown)])`
    }
    if (isPlainObject(node.additionalProperties)) {
      return `Schema.StructWithRest(${structExpr}, [Schema.Record(Schema.String, ${emitSchemaExpr(node.additionalProperties)})])`
    }
    return structExpr
  }

  if (node.type === "array") {
    const itemExpr = node.items !== undefined ? emitSchemaExpr(node.items) : "Schema.Unknown"
    const checks = []
    if (typeof node.minItems === "number" && node.minItems > 0) {
      checks.push(`Schema.isMinLength(${node.minItems})`)
    }
    if (typeof node.maxItems === "number") {
      checks.push(`Schema.isMaxLength(${node.maxItems})`)
    }
    return checks.length > 0
      ? `Schema.Array(${itemExpr}).check(${checks.join(", ")})`
      : `Schema.Array(${itemExpr})`
  }

  if (node.type === "string") {
    const checks = []
    if (typeof node.minLength === "number" && node.minLength > 0) {
      checks.push(`Schema.isMinLength(${node.minLength})`)
    }
    if (typeof node.maxLength === "number") {
      checks.push(`Schema.isMaxLength(${node.maxLength})`)
    }
    if (typeof node.pattern === "string") {
      checks.push(`Schema.isPattern(new RegExp(${JSON.stringify(node.pattern)}))`)
    }
    return checks.length > 0
      ? `Schema.String.check(${checks.join(", ")})`
      : "Schema.String"
  }

  if (node.type === "integer") {
    const checks = []
    if (
      typeof node.minimum === "number" &&
      Number.isSafeInteger(node.minimum)
    ) {
      checks.push(`Schema.isGreaterThanOrEqualTo(${node.minimum})`)
    }
    if (
      typeof node.maximum === "number" &&
      Number.isSafeInteger(node.maximum)
    ) {
      checks.push(`Schema.isLessThanOrEqualTo(${node.maximum})`)
    }
    return checks.length > 0
      ? `Schema.Int.check(${checks.join(", ")})`
      : "Schema.Int"
  }

  if (node.type === "number") {
    const checks = []
    if (typeof node.minimum === "number" && Number.isFinite(node.minimum)) {
      checks.push(`Schema.isGreaterThanOrEqualTo(${node.minimum})`)
    }
    if (typeof node.maximum === "number" && Number.isFinite(node.maximum)) {
      checks.push(`Schema.isLessThanOrEqualTo(${node.maximum})`)
    }
    return checks.length > 0
      ? `Schema.Number.check(${checks.join(", ")})`
      : "Schema.Number"
  }

  if (node.type === "boolean") return "Schema.Boolean"
  if (node.type === "null") return "Schema.Null"

  // Empty schema `{}` (like `Error.data` or `ToolCallUpdate.rawInput`) accepts any value
  return "Schema.Unknown"
}

const generateSchemaFile = (rawSchema, versionLabel) => {
  const rawDefs = rawSchema.$defs ?? {}
  const flattened = {}
  for (const [name, def] of Object.entries(rawDefs)) {
    flattened[name] = flattenCompositions(normalizeKeywords(def), rawDefs)
  }

  const orderedNames = topoSortDefs(flattened)
  const blocks = []

  for (const name of orderedNames) {
    const expr = emitSchemaExpr(flattened[name])
    blocks.push(`export const ${name} = ${expr}\nexport type ${name} = typeof ${name}.Type`)
  }

  const header = [
    "// AUTO-GENERATED by scripts/generate-acp-schemas.mjs — DO NOT EDIT MANUALLY.",
    `// Source: ACP ${versionLabel} schema.unstable.json (${orderedNames.length} definitions)`,
    "",
    'import * as Schema from "effect/Schema"',
    ""
  ]

  return {
    count: orderedNames.length,
    content: `${header.join("\n")}\n${blocks.join("\n\n")}\n`
  }
}

const generateMetaFile = ({ v1Stable, v1Unstable, v2Stable, v2Unstable }) => {
  const agentMethods = sortedObject({
    ...(v1Unstable.agentMethods ?? {}),
    ...(v2Unstable.agentMethods ?? {})
  })
  const clientMethods = sortedObject({
    ...(v1Unstable.clientMethods ?? {}),
    ...(v2Unstable.clientMethods ?? {})
  })
  const protocolMethods = sortedObject({
    ...(v1Unstable.protocolMethods ?? {}),
    ...(v2Unstable.protocolMethods ?? {})
  })
  const proxyMethods = sortedObject({
    ...(v1Unstable.proxyMethods ?? {}),
    ...(v2Unstable.proxyMethods ?? {})
  })

  const v1Methods = {
    version: v1Unstable.version,
    agent: sortedObject(v1Unstable.agentMethods ?? {}),
    client: sortedObject(v1Unstable.clientMethods ?? {}),
    protocol: sortedObject(v1Unstable.protocolMethods ?? {}),
    proxy: sortedObject(v1Unstable.proxyMethods ?? {}),
    stableAgent: sortedObject(v1Stable.agentMethods ?? {}),
    stableClient: sortedObject(v1Stable.clientMethods ?? {})
  }

  const v2Methods = {
    version: v2Unstable.version,
    agent: sortedObject(v2Unstable.agentMethods ?? {}),
    client: sortedObject(v2Unstable.clientMethods ?? {}),
    protocol: sortedObject(v2Unstable.protocolMethods ?? {}),
    proxy: sortedObject(v2Unstable.proxyMethods ?? {}),
    stableAgent: sortedObject(v2Stable.agentMethods ?? {}),
    stableClient: sortedObject(v2Stable.clientMethods ?? {})
  }

  return [
    "// AUTO-GENERATED by scripts/generate-acp-schemas.mjs — DO NOT EDIT MANUALLY.",
    "// Source: ACP v1 & v2 meta.json + meta.unstable.json",
    "",
    `export const ACP_V1_VERSION = ${JSON.stringify(v1Unstable.version)} as const`,
    `export const ACP_V2_VERSION = ${JSON.stringify(v2Unstable.version)} as const`,
    `export const PROTOCOL_VERSION = ACP_V2_VERSION`,
    "",
    `export const AGENT_METHODS = ${JSON.stringify(agentMethods, null, 2)} as const`,
    "",
    `export const CLIENT_METHODS = ${JSON.stringify(clientMethods, null, 2)} as const`,
    "",
    `export const PROTOCOL_METHODS = ${JSON.stringify(protocolMethods, null, 2)} as const`,
    "",
    `export const PROXY_METHODS = ${JSON.stringify(proxyMethods, null, 2)} as const`,
    "",
    `export const ACP_V1_METHODS = ${JSON.stringify(v1Methods, null, 2)} as const`,
    "",
    `export const ACP_V2_METHODS = ${JSON.stringify(v2Methods, null, 2)} as const`,
    "",
    "export type AgentMethod = (typeof AGENT_METHODS)[keyof typeof AGENT_METHODS]",
    "export type ClientMethod = (typeof CLIENT_METHODS)[keyof typeof CLIENT_METHODS]",
    "export type ProtocolMethod = (typeof PROTOCOL_METHODS)[keyof typeof PROTOCOL_METHODS]",
    "export type ProxyMethod = (typeof PROXY_METHODS)[keyof typeof PROXY_METHODS]",
    ""
  ].join("\n")
}

const parseArgs = (argv) => {
  let schemaRoot = DEFAULT_SCHEMA_ROOT
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--upstream" && argv[i + 1]) {
      schemaRoot = path.resolve(argv[i + 1])
      i += 1
    }
  }
  return { schemaRoot }
}

const readJson = async (filePath) => JSON.parse(await fs.readFile(filePath, "utf8"))

const main = async () => {
  const { schemaRoot } = parseArgs(process.argv.slice(2))

  const [v1Schema, v2Schema, v1StableMeta, v1UnstableMeta, v2StableMeta, v2UnstableMeta] =
    await Promise.all([
      readJson(path.join(schemaRoot, "v1", "schema.unstable.json")),
      readJson(path.join(schemaRoot, "v2", "schema.unstable.json")),
      readJson(path.join(schemaRoot, "v1", "meta.json")),
      readJson(path.join(schemaRoot, "v1", "meta.unstable.json")),
      readJson(path.join(schemaRoot, "v2", "meta.json")),
      readJson(path.join(schemaRoot, "v2", "meta.unstable.json"))
    ])

  const v1Generated = generateSchemaFile(v1Schema, "v1")
  const v2Generated = generateSchemaFile(v2Schema, "v2")
  const metaGenerated = generateMetaFile({
    v1Stable: v1StableMeta,
    v1Unstable: v1UnstableMeta,
    v2Stable: v2StableMeta,
    v2Unstable: v2UnstableMeta
  })

  await fs.mkdir(OUTPUT_DIR, { recursive: true })
  await Promise.all([
    fs.writeFile(path.join(OUTPUT_DIR, "meta.gen.ts"), metaGenerated, "utf8"),
    fs.writeFile(path.join(OUTPUT_DIR, "schema-v1.gen.ts"), v1Generated.content, "utf8"),
    fs.writeFile(path.join(OUTPUT_DIR, "schema-v2.gen.ts"), v2Generated.content, "utf8")
  ])

  console.log(
    `Generated ACP schemas: ${v1Generated.count} v1 defs, ${v2Generated.count} v2 defs, meta.gen.ts`
  )
}

await main()
