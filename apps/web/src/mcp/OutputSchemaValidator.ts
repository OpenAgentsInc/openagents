/**
 * Strict JSON Schema validator for MCP tool `outputSchema` enforcement against
 * `CallToolResult.structuredContent` (MCP `2025-06-18` / `2026-07-28`).
 *
 * Supports JSON Schema Draft 2020-12 and Draft-07 keywords emitted by Effect `Schema`,
 * Zod, Pydantic, and standard MCP tool servers:
 *  - `$ref` (local JSON Pointers into `$defs` / `definitions` / root), with cycle guard
 *  - `type` (string or array), `nullable`, `const`, `enum`
 *  - `allOf`, `anyOf`, `oneOf`, `not`
 *  - Object: `required`, `properties`, `patternProperties`, `additionalProperties`, `minProperties`, `maxProperties`
 *  - Array: `prefixItems`, `items`, `minItems`, `maxItems`, `uniqueItems`
 *  - String: `minLength`, `maxLength`, `pattern`
 *  - Number: `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf`
 */

const MAX_DIAGNOSTICS = 20

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

const deepEqual = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true
  if (typeof a !== typeof b || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false
    }
    return true
  }
  if (typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a as Record<string, unknown>)
    const kb = Object.keys(b as Record<string, unknown>)
    if (ka.length !== kb.length) return false
    for (const k of ka) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false
      if (!deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) {
        return false
      }
    }
    return true
  }
  return false
}

const jsonTypeOf = (value: unknown): string => {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number"
  return typeof value
}

const matchesJsonType = (value: unknown, expected: string): boolean => {
  switch (expected) {
    case "null":
      return value === null
    case "boolean":
      return typeof value === "boolean"
    case "string":
      return typeof value === "string"
    case "number":
      return typeof value === "number" && Number.isFinite(value)
    case "integer":
      return typeof value === "number" && Number.isInteger(value)
    case "array":
      return Array.isArray(value)
    case "object":
      return isRecord(value)
    default:
      return true
  }
}

const decodePointerSegment = (segment: string): string =>
  segment.replace(/~1/g, "/").replace(/~0/g, "~")

const resolveLocalRef = (root: unknown, ref: string): unknown | undefined => {
  if (ref === "#") return root
  if (!ref.startsWith("#/")) return undefined
  const parts = ref.slice(2).split("/").map(decodePointerSegment)
  let current: unknown = root
  for (const part of parts) {
    if (Array.isArray(current)) {
      const idx = Number(part)
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return undefined
      current = current[idx]
    } else if (isRecord(current) && Object.prototype.hasOwnProperty.call(current, part)) {
      current = current[part]
    } else {
      return undefined
    }
  }
  return current
}

const formatPath = (parent: string, key: string): string =>
  /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key) ? `${parent}.${key}` : `${parent}[${JSON.stringify(key)}]`

const validateNode = (
  value: unknown,
  schema: unknown,
  root: unknown,
  path: string,
  errors: Array<string>,
  activeRefs: ReadonlySet<string>
): void => {
  if (errors.length >= MAX_DIAGNOSTICS) return
  if (schema === true || schema === undefined || schema === null) return
  if (schema === false) {
    errors.push(`${path}: value disallowed by false schema`)
    return
  }
  if (!isRecord(schema)) return

  // $ref resolution (with cycle guard)
  if (typeof schema["$ref"] === "string") {
    const ref = schema["$ref"]
    if (!activeRefs.has(ref)) {
      const resolved = resolveLocalRef(root, ref)
      if (resolved !== undefined) {
        const nextRefs = new Set(activeRefs)
        nextRefs.add(ref)
        validateNode(value, resolved, root, path, errors, nextRefs)
      }
    }
  }

  // Nullable support (OpenAPI / Draft-07)
  if (value === null && schema["nullable"] === true) {
    return
  }

  // const
  if (Object.prototype.hasOwnProperty.call(schema, "const")) {
    if (!deepEqual(value, schema["const"])) {
      errors.push(`${path}: expected constant ${JSON.stringify(schema["const"])}`)
      return
    }
  }

  // enum
  if (Array.isArray(schema["enum"])) {
    const matched = schema["enum"].some((candidate) => deepEqual(value, candidate))
    if (!matched) {
      errors.push(`${path}: value ${JSON.stringify(value)} is not in enum`)
    }
  }

  // type
  const rawType = schema["type"]
  if (typeof rawType === "string") {
    if (!matchesJsonType(value, rawType)) {
      errors.push(`${path}: expected type '${rawType}', got '${jsonTypeOf(value)}'`)
      return
    }
  } else if (Array.isArray(rawType)) {
    const types = rawType.filter((t): t is string => typeof t === "string")
    if (types.length > 0 && !types.some((t) => matchesJsonType(value, t))) {
      errors.push(`${path}: expected type in [${types.join(", ")}], got '${jsonTypeOf(value)}'`)
      return
    }
  }

  // Combinators: allOf / anyOf / oneOf / not
  if (Array.isArray(schema["allOf"])) {
    for (const sub of schema["allOf"]) {
      validateNode(value, sub, root, path, errors, activeRefs)
      if (errors.length >= MAX_DIAGNOSTICS) return
    }
  }
  if (Array.isArray(schema["anyOf"]) && schema["anyOf"].length > 0) {
    let anyPassed = false
    for (const sub of schema["anyOf"]) {
      const subErrors: Array<string> = []
      validateNode(value, sub, root, path, subErrors, activeRefs)
      if (subErrors.length === 0) {
        anyPassed = true
        break
      }
    }
    if (!anyPassed) {
      errors.push(`${path}: value did not satisfy anyOf schema`)
    }
  }
  if (Array.isArray(schema["oneOf"]) && schema["oneOf"].length > 0) {
    let passCount = 0
    for (const sub of schema["oneOf"]) {
      const subErrors: Array<string> = []
      validateNode(value, sub, root, path, subErrors, activeRefs)
      if (subErrors.length === 0) passCount += 1
    }
    if (passCount !== 1) {
      errors.push(`${path}: value matched ${passCount} branches of oneOf (expected exactly 1)`)
    }
  }
  if (Object.prototype.hasOwnProperty.call(schema, "not")) {
    const subErrors: Array<string> = []
    validateNode(value, schema["not"], root, path, subErrors, activeRefs)
    if (subErrors.length === 0) {
      errors.push(`${path}: value matched forbidden 'not' schema`)
    }
  }

  // String constraints
  if (typeof value === "string") {
    if (typeof schema["minLength"] === "number" && value.length < schema["minLength"]) {
      errors.push(`${path}: string length ${value.length} < minLength ${schema["minLength"]}`)
    }
    if (typeof schema["maxLength"] === "number" && value.length > schema["maxLength"]) {
      errors.push(`${path}: string length ${value.length} > maxLength ${schema["maxLength"]}`)
    }
    if (typeof schema["pattern"] === "string") {
      try {
        const re = new RegExp(schema["pattern"])
        if (!re.test(value)) {
          errors.push(`${path}: string did not match pattern /${schema["pattern"]}/`)
        }
      } catch {
        // Ignore invalid remote regex patterns
      }
    }
  }

  // Number constraints
  if (typeof value === "number" && Number.isFinite(value)) {
    if (typeof schema["minimum"] === "number") {
      if (schema["exclusiveMinimum"] === true) {
        if (value <= schema["minimum"]) {
          errors.push(`${path}: ${value} must be > ${schema["minimum"]}`)
        }
      } else if (value < schema["minimum"]) {
        errors.push(`${path}: ${value} < minimum ${schema["minimum"]}`)
      }
    }
    if (typeof schema["exclusiveMinimum"] === "number" && value <= schema["exclusiveMinimum"]) {
      errors.push(`${path}: ${value} <= exclusiveMinimum ${schema["exclusiveMinimum"]}`)
    }
    if (typeof schema["maximum"] === "number") {
      if (schema["exclusiveMaximum"] === true) {
        if (value >= schema["maximum"]) {
          errors.push(`${path}: ${value} must be < ${schema["maximum"]}`)
        }
      } else if (value > schema["maximum"]) {
        errors.push(`${path}: ${value} > maximum ${schema["maximum"]}`)
      }
    }
    if (typeof schema["exclusiveMaximum"] === "number" && value >= schema["exclusiveMaximum"]) {
      errors.push(`${path}: ${value} >= exclusiveMaximum ${schema["exclusiveMaximum"]}`)
    }
    if (typeof schema["multipleOf"] === "number" && schema["multipleOf"] > 0) {
      const ratio = value / schema["multipleOf"]
      if (Math.abs(ratio - Math.round(ratio)) > 1e-9) {
        errors.push(`${path}: ${value} is not a multiple of ${schema["multipleOf"]}`)
      }
    }
  }

  // Array constraints
  if (Array.isArray(value)) {
    if (typeof schema["minItems"] === "number" && value.length < schema["minItems"]) {
      errors.push(`${path}: array length ${value.length} < minItems ${schema["minItems"]}`)
    }
    if (typeof schema["maxItems"] === "number" && value.length > schema["maxItems"]) {
      errors.push(`${path}: array length ${value.length} > maxItems ${schema["maxItems"]}`)
    }
    if (schema["uniqueItems"] === true) {
      for (let i = 0; i < value.length; i += 1) {
        for (let j = i + 1; j < value.length; j += 1) {
          if (deepEqual(value[i], value[j])) {
            errors.push(`${path}: duplicate array items at indices ${i} and ${j}`)
            i = value.length
            break
          }
        }
      }
    }
    let startIdx = 0
    if (Array.isArray(schema["prefixItems"])) {
      const prefix = schema["prefixItems"]
      for (let i = 0; i < Math.min(prefix.length, value.length); i += 1) {
        validateNode(value[i], prefix[i], root, `${path}[${i}]`, errors, activeRefs)
        if (errors.length >= MAX_DIAGNOSTICS) return
      }
      startIdx = prefix.length
    }
    if (Object.prototype.hasOwnProperty.call(schema, "items")) {
      const itemsSchema = schema["items"]
      if (Array.isArray(itemsSchema)) {
        for (let i = 0; i < Math.min(itemsSchema.length, value.length); i += 1) {
          validateNode(value[i], itemsSchema[i], root, `${path}[${i}]`, errors, activeRefs)
          if (errors.length >= MAX_DIAGNOSTICS) return
        }
      } else {
        for (let i = startIdx; i < value.length; i += 1) {
          validateNode(value[i], itemsSchema, root, `${path}[${i}]`, errors, activeRefs)
          if (errors.length >= MAX_DIAGNOSTICS) return
        }
      }
    }
  }

  // Object constraints
  if (isRecord(value)) {
    const keys = Object.keys(value)
    if (typeof schema["minProperties"] === "number" && keys.length < schema["minProperties"]) {
      errors.push(`${path}: object has ${keys.length} properties < minProperties ${schema["minProperties"]}`)
    }
    if (typeof schema["maxProperties"] === "number" && keys.length > schema["maxProperties"]) {
      errors.push(`${path}: object has ${keys.length} properties > maxProperties ${schema["maxProperties"]}`)
    }

    if (Array.isArray(schema["required"])) {
      for (const reqKey of schema["required"]) {
        if (typeof reqKey !== "string") continue
        if (!Object.prototype.hasOwnProperty.call(value, reqKey) || value[reqKey] === undefined) {
          errors.push(`${path}: missing required property '${reqKey}'`)
          if (errors.length >= MAX_DIAGNOSTICS) return
        }
      }
    }

    const properties = isRecord(schema["properties"]) ? schema["properties"] : undefined
    const patternProperties = isRecord(schema["patternProperties"])
      ? schema["patternProperties"]
      : undefined
    const hasAdditional = Object.prototype.hasOwnProperty.call(schema, "additionalProperties")
    const additionalSchema = hasAdditional ? schema["additionalProperties"] : undefined

    for (const k of keys) {
      if (value[k] === undefined) continue
      let matched = false
      if (properties && Object.prototype.hasOwnProperty.call(properties, k)) {
        matched = true
        validateNode(value[k], properties[k], root, formatPath(path, k), errors, activeRefs)
      }
      if (patternProperties) {
        for (const [pat, sub] of Object.entries(patternProperties)) {
          try {
            if (new RegExp(pat).test(k)) {
              matched = true
              validateNode(value[k], sub, root, formatPath(path, k), errors, activeRefs)
            }
          } catch {
            // ignore invalid remote regex
          }
        }
      }
      if (!matched && hasAdditional) {
        if (additionalSchema === false) {
          errors.push(`${formatPath(path, k)}: additional property not allowed`)
        } else if (additionalSchema !== true) {
          validateNode(value[k], additionalSchema, root, formatPath(path, k), errors, activeRefs)
        }
      }
      if (errors.length >= MAX_DIAGNOSTICS) return
    }
  }
}

/**
 * Validates a tool call's `structuredContent` against its declared JSON Schema `outputSchema`.
 * Returns an array of diagnostic strings (empty array means valid).
 */
export const validateOutputAgainstSchema = (
  structuredContent: unknown,
  outputSchema: unknown
): ReadonlyArray<string> => {
  if (outputSchema === undefined || outputSchema === null) return []
  const errors: Array<string> = []
  validateNode(structuredContent, outputSchema, outputSchema, "$", errors, new Set())
  return errors
}

/**
 * Validates outbound tool `arguments` against a tool's declared JSON Schema `inputSchema`
 * BEFORE any remote MCP network request is sent (#14528).
 */
export const validateInputAgainstSchema = (
  argumentsPayload: unknown,
  inputSchema: unknown
): ReadonlyArray<string> => {
  if (inputSchema === undefined || inputSchema === null) return []
  const normalizedArgs = argumentsPayload === undefined ? {} : argumentsPayload
  const errors: Array<string> = []
  validateNode(normalizedArgs, inputSchema, inputSchema, "$", errors, new Set())
  return errors
}
