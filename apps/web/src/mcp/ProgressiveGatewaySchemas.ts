import { Schema } from "effect"

/**
 * Schemas, JSON Schema normalization, compact TypeScript signature rendering,
 * and fuzzy path suggestion helpers for `ProgressiveGateway`.
 */

export const GatewayUnavailableEntrySchema = Schema.Struct({
  namespace: Schema.String,
  reason: Schema.String
})
export type GatewayUnavailableEntry = typeof GatewayUnavailableEntrySchema.Type

export const GatewayNamespaceSummarySchema = Schema.Struct({
  namespace: Schema.String,
  source: Schema.Literals(["builtin", "connector"]),
  toolCount: Schema.Number,
  description: Schema.optional(Schema.String)
})
export type GatewayNamespaceSummary = typeof GatewayNamespaceSummarySchema.Type

export const GatewaySearchItemSchema = Schema.Struct({
  path: Schema.String,
  namespace: Schema.String,
  description: Schema.String,
  input: Schema.String,
  inputTruncated: Schema.optional(Schema.Literal(true)),
  readOnly: Schema.Boolean,
  destructive: Schema.Boolean
})
export type GatewaySearchItem = typeof GatewaySearchItemSchema.Type

export const GatewaySearchInputSchema = Schema.Struct({
  query: Schema.optional(Schema.String),
  namespace: Schema.optional(Schema.String),
  project_id: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.Number),
  offset: Schema.optional(Schema.Number)
})
export type GatewaySearchInput = typeof GatewaySearchInputSchema.Type

export const GatewaySearchResultSchema = Schema.Struct({
  items: Schema.Array(GatewaySearchItemSchema),
  namespaces: Schema.Array(GatewayNamespaceSummarySchema),
  totalMatches: Schema.Number,
  remaining: Schema.Number,
  next: Schema.NullOr(
    Schema.Struct({
      query: Schema.optional(Schema.String),
      namespace: Schema.optional(Schema.String),
      project_id: Schema.optional(Schema.String),
      limit: Schema.Number,
      offset: Schema.Number
    })
  ),
  unavailable: Schema.Array(GatewayUnavailableEntrySchema)
})
export type GatewaySearchResult = typeof GatewaySearchResultSchema.Type

export const GatewayDescribeInputSchema = Schema.Struct({
  paths: Schema.Array(Schema.String),
  project_id: Schema.optional(Schema.String)
})
export type GatewayDescribeInput = typeof GatewayDescribeInputSchema.Type

export const GatewayDescribeItemSchema = Schema.Struct({
  path: Schema.String,
  namespace: Schema.String,
  description: Schema.String,
  signature: Schema.String,
  inputSchema: Schema.Unknown,
  outputSchema: Schema.optional(Schema.Unknown),
  annotations: Schema.Struct({
    readOnlyHint: Schema.Boolean,
    destructiveHint: Schema.Boolean,
    idempotentHint: Schema.Boolean,
    openWorldHint: Schema.Boolean
  })
})
export type GatewayDescribeItem = typeof GatewayDescribeItemSchema.Type

export const GatewayDescribeResultSchema = Schema.Struct({
  items: Schema.Array(GatewayDescribeItemSchema),
  missing: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      matches: Schema.Array(Schema.String)
    })
  ),
  unavailable: Schema.Array(GatewayUnavailableEntrySchema)
})
export type GatewayDescribeResult = typeof GatewayDescribeResultSchema.Type

const SPECIAL_NUMBER_LITERALS = new Set(["Infinity", "-Infinity", "NaN"])

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

const isSpecialNumberEnumBranch = (node: unknown): boolean => {
  if (!isPlainRecord(node)) return false
  if (typeof node["const"] === "string" && SPECIAL_NUMBER_LITERALS.has(node["const"])) {
    return true
  }
  const en = node["enum"]
  if (
    Array.isArray(en) &&
    en.length > 0 &&
    en.every((v) => typeof v === "string" && SPECIAL_NUMBER_LITERALS.has(v))
  ) {
    return true
  }
  return false
}

const isNumberSchemaBranch = (node: unknown): boolean => {
  if (!isPlainRecord(node)) return false
  const t = node["type"]
  if (t === "number" || t === "integer") return true
  if (Array.isArray(t) && t.some((x) => x === "number" || x === "integer")) return true
  return false
}

export const normalizeJsonSchema = (raw: unknown): unknown => {
  if (!isPlainRecord(raw)) return raw
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (k === "properties" && isPlainRecord(v)) {
      const nextProps: Record<string, unknown> = {}
      for (const [pk, pv] of Object.entries(v)) {
        nextProps[pk] = normalizeJsonSchema(pv)
      }
      out[k] = nextProps
    } else if ((k === "$defs" || k === "definitions") && isPlainRecord(v)) {
      const nextDefs: Record<string, unknown> = {}
      for (const [dk, dv] of Object.entries(v)) {
        nextDefs[dk] = normalizeJsonSchema(dv)
      }
      out[k] = nextDefs
    } else if (k === "items") {
      out[k] = Array.isArray(v) ? v.map(normalizeJsonSchema) : normalizeJsonSchema(v)
    } else if (k === "additionalProperties" && isPlainRecord(v)) {
      out[k] = normalizeJsonSchema(v)
    } else if (k === "allOf" && Array.isArray(v)) {
      out[k] = v.map(normalizeJsonSchema)
    } else if ((k === "anyOf" || k === "oneOf") && Array.isArray(v)) {
      const flattened: Array<unknown> = []
      const pushBranch = (b: unknown) => {
        const norm = normalizeJsonSchema(b)
        if (
          isPlainRecord(norm) &&
          Array.isArray(norm[k]) &&
          Object.keys(norm).every((bk) => bk === k)
        ) {
          for (const inner of norm[k] as ReadonlyArray<unknown>) pushBranch(inner)
          return
        }
        flattened.push(norm)
      }
      for (const member of v) pushBranch(member)

      const hasNum = flattened.some(isNumberSchemaBranch)
      const filtered = hasNum
        ? flattened.filter((b) => !isSpecialNumberEnumBranch(b))
        : flattened

      const seen = new Set<string>()
      const deduped: Array<unknown> = []
      for (const branch of filtered) {
        let key: string
        try {
          key = JSON.stringify(branch)
        } catch {
          key = String(branch)
        }
        if (!seen.has(key)) {
          seen.add(key)
          deduped.push(branch)
        }
      }
      out[k] = deduped
    } else if (k === "type" && Array.isArray(v)) {
      const dedupedTypes = Array.from(new Set(v.map((x) => String(x))))
      out[k] = dedupedTypes.length === 1 ? dedupedTypes[0] : dedupedTypes
    } else {
      out[k] = v
    }
  }

  for (const comb of ["anyOf", "oneOf"] as const) {
    const branches = out[comb]
    if (Array.isArray(branches) && branches.length === 1 && isPlainRecord(branches[0])) {
      const single = branches[0]
      const rest: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(out)) {
        if (k !== comb) rest[k] = v
      }
      return { ...rest, ...single }
    }
  }

  return out
}

const resolveLocalRef = (
  ref: string,
  defs: Record<string, unknown> | undefined
): unknown => {
  if (!defs) return undefined
  const m = /^#\/(?:\$defs|definitions)\/(.+)$/.exec(ref)
  if (!m) return undefined
  const key = decodeURIComponent(m[1]!).replace(/~1/g, "/").replace(/~0/g, "~")
  return defs[key]
}

const splitTopLevelUnion = (expr: string): Array<string> => {
  const out: Array<string> = []
  let depth = 0
  let inQuote = false
  let escaped = false
  let start = 0
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!
    if (inQuote) {
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === "\"") inQuote = false
      continue
    }
    if (ch === "\"") {
      inQuote = true
    } else if (ch === "{" || ch === "[" || ch === "<" || ch === "(") {
      depth++
    } else if (ch === "}" || ch === "]" || ch === ">" || ch === ")") {
      depth = Math.max(0, depth - 1)
    } else if (ch === "|" && depth === 0) {
      out.push(expr.slice(start, i).trim())
      start = i + 1
    }
  }
  out.push(expr.slice(start).trim())
  return out
}

const renderUnionTypes = (
  members: ReadonlyArray<unknown>,
  depth: number,
  defs: Record<string, unknown> | undefined,
  seenRefs: Set<string>
): string => {
  const renderedParts: Array<string> = []
  const pushType = (expr: string) => {
    for (const part of splitTopLevelUnion(expr)) {
      if (part.length > 0) renderedParts.push(part)
    }
  }
  const hasNumBranch = members.some(isNumberSchemaBranch)
  for (const m of members) {
    if (hasNumBranch && isSpecialNumberEnumBranch(m)) continue
    pushType(renderSchemaTypeInner(m, depth + 1, defs, seenRefs))
  }
  const hasNumRendered = renderedParts.includes("number")
  const seen = new Set<string>()
  const deduped: Array<string> = []
  for (const part of renderedParts) {
    if (
      hasNumRendered &&
      (part === "\"Infinity\"" || part === "\"-Infinity\"" || part === "\"NaN\"")
    ) {
      continue
    }
    if (!seen.has(part)) {
      seen.add(part)
      deduped.push(part)
    }
  }
  return deduped.length > 0 ? deduped.join(" | ") : "unknown"
}

const renderSchemaTypeInner = (
  raw: unknown,
  depth: number,
  defs: Record<string, unknown> | undefined,
  seenRefs: Set<string>
): string => {
  if (!isPlainRecord(raw)) return "unknown"
  const s = raw

  if (typeof s["$ref"] === "string") {
    const ref = s["$ref"]
    if (seenRefs.has(ref)) return "unknown"
    const target = resolveLocalRef(ref, defs)
    if (target !== undefined) {
      const nextSeen = new Set(seenRefs)
      nextSeen.add(ref)
      return renderSchemaTypeInner(target, depth + 1, defs, nextSeen)
    }
  }

  if (Object.prototype.hasOwnProperty.call(s, "const")) {
    return JSON.stringify(s["const"])
  }
  if (Array.isArray(s["enum"]) && s["enum"].length > 0) {
    const unique = Array.from(new Set(s["enum"].map((v) => JSON.stringify(v))))
    return unique.join(" | ")
  }
  const t = s["type"]
  if (t === "string") return "string"
  if (t === "number" || t === "integer") return "number"
  if (t === "boolean") return "boolean"
  if (t === "null") return "null"

  if (depth > 8) return "unknown"

  if (Array.isArray(s["anyOf"]) && s["anyOf"].length > 0) {
    return renderUnionTypes(s["anyOf"], depth, defs, seenRefs)
  }
  if (Array.isArray(s["oneOf"]) && s["oneOf"].length > 0) {
    return renderUnionTypes(s["oneOf"], depth, defs, seenRefs)
  }
  if (Array.isArray(s["allOf"]) && s["allOf"].length > 0) {
    const parts = Array.from(
      new Set(s["allOf"].map((m) => renderSchemaTypeInner(m, depth + 1, defs, seenRefs)))
    )
    return parts.join(" & ")
  }
  if (Array.isArray(t)) {
    const unique = Array.from(
      new Set(t.map((x) => (x === "integer" ? "number" : String(x))))
    )
    return unique.join(" | ")
  }
  if (t === "array") {
    return `Array<${renderSchemaTypeInner(s["items"], depth + 1, defs, seenRefs)}>`
  }
  if (t === "object" || isPlainRecord(s["properties"])) {
    const hasProperties = isPlainRecord(s["properties"])
    const props = (hasProperties ? s["properties"] : {}) as Record<string, unknown>
    const required = new Set(Array.isArray(s["required"]) ? s["required"].map(String) : [])
    const entries = Object.entries(props)
    if (entries.length === 0) {
      if (isPlainRecord(s["additionalProperties"])) {
        return `Record<string, ${renderSchemaTypeInner(s["additionalProperties"], depth + 1, defs, seenRefs)}>`
      }
      if (!hasProperties && s["additionalProperties"] !== false) {
        return "Record<string, unknown>"
      }
      return "{}"
    }
    const parts = entries.map(([k, v]) => {
      const opt = required.has(k) ? "" : "?"
      const safeKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? k : JSON.stringify(k)
      return `${safeKey}${opt}: ${renderSchemaTypeInner(v, depth + 1, defs, seenRefs)}`
    })
    return `{ ${parts.join("; ")} }`
  }
  return "unknown"
}

const renderSchemaType = (raw: unknown, depth = 0): string => {
  const normalized = normalizeJsonSchema(raw)
  const defs =
    isPlainRecord(normalized) && isPlainRecord(normalized["$defs"])
      ? (normalized["$defs"] as Record<string, unknown>)
      : isPlainRecord(normalized) && isPlainRecord(normalized["definitions"])
        ? (normalized["definitions"] as Record<string, unknown>)
        : undefined
  return renderSchemaTypeInner(normalized, depth, defs, new Set())
}

export const formatCompactInputPreview = (
  schema: unknown,
  maxChars = 600
): { readonly text: string; readonly truncated: boolean } => {
  const rendered = renderSchemaType(schema)
  if (rendered.length <= maxChars) {
    return { text: rendered, truncated: false }
  }
  return { text: `${rendered.slice(0, Math.max(16, maxChars - 1))}…`, truncated: true }
}

export const formatFullSignature = (path: string, inputSchema: unknown, outputSchema: unknown): string => {
  const inputType = renderSchemaType(inputSchema)
  const outputType = outputSchema !== undefined ? renderSchemaType(outputSchema) : "unknown"
  return `tools.${path}(input: ${inputType}): Promise<${outputType}>`
}

export const truncateOneLine = (text: string, maxChars: number): string => {
  const single = text.replace(/\s+/g, " ").trim()
  if (single.length <= maxChars) return single
  return `${single.slice(0, Math.max(16, maxChars - 1))}…`
}

const levenshtein = (a: string, b: string): number => {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length
  const prev = new Array<number>(b.length + 1)
  const curr = new Array<number>(b.length + 1)
  for (let j = 0; j <= b.length; j++) prev[j] = j
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost)
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j]!
  }
  return prev[b.length]!
}

export const suggestClosestPaths = (
  missingPath: string,
  allPaths: ReadonlyArray<string>,
  limit = 5
): Array<string> => {
  const needle = missingPath.toLowerCase().replace(/^tools\./, "").trim()
  const needleTokens = needle.split(/[._\-\s/]+/).filter((t) => t.length > 0)
  return [...allPaths]
    .map((candidate) => {
      const lower = candidate.toLowerCase()
      let overlap = 0
      for (const tok of needleTokens) {
        if (lower.includes(tok)) overlap += 3
      }
      const dist = levenshtein(needle, lower)
      const score = overlap * 10 - dist
      return { candidate, score }
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((r) => r.candidate)
}

export const normalizeToolPath = (raw: string): string =>
  raw.trim().replace(/^tools\./, "").replace(/__/, ".")

export const toPlainJson = (value: unknown): unknown => {
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return String(value)
  }
}
