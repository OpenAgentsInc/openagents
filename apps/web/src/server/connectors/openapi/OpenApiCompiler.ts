import { Data, Effect } from "effect"
import type { ConnectorAccessMode } from "@openagentsinc/shared/scoped-connectors.ts"
import { planOperationNames } from "./OpenApiNames.ts"

/**
 * Pure Effect v4 OpenAPI 2.0 / 3.0 / 3.1 → Typed Tool Compiler.
 *
 * Adapted from MIT-licensed `UsefulSoftwareCo/executor` (`v2`, commit `39fbe4c1b`,
 * `packages/apps/src/implementation/{openapi,openapi-compile,openapi-document}.ts`).
 *
 * Zero external runtime dependencies; produces self-contained JSON Schemas with
 * cycle-safe `$defs` reachability bundling, mount-bound parameter defaults, and
 * automatic `ConnectorAccessMode` read/write enforcement.
 */

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<JsonValue>
  | { readonly [key: string]: JsonValue }

export type JsonObject = { readonly [key: string]: JsonValue }

export class OpenApiCompileError extends Data.TaggedError("OpenApiCompileError")<{
  readonly code: "invalid_document" | "invalid_server" | "no_operations" | "invalid_filter"
  readonly message: string
}> {}

export type OpenApiHttpMethod = "GET" | "HEAD" | "OPTIONS" | "POST" | "PUT" | "PATCH" | "DELETE"

export const OPENAPI_HTTP_METHODS: ReadonlyArray<OpenApiHttpMethod> = [
  "GET",
  "HEAD",
  "OPTIONS",
  "POST",
  "PUT",
  "PATCH",
  "DELETE"
]

export const isOpenApiReadMethod = (method: OpenApiHttpMethod): boolean =>
  method === "GET" || method === "HEAD" || method === "OPTIONS"

export interface OpenApiParameterSpec {
  readonly name: string
  readonly in: "path" | "query" | "header"
  readonly required: boolean
  readonly description?: string | undefined
  readonly schema: JsonObject
}

export interface OpenApiRequestBodySpec {
  readonly required: boolean
  readonly mediaType: string
  readonly description?: string | undefined
  readonly schema: JsonObject
}

export interface OpenApiParameterDefaults {
  readonly path?: Readonly<Record<string, string>> | undefined
  readonly query?: Readonly<Record<string, string>> | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
}

export interface CompiledOpenApiOperation {
  /** Deterministic `<group>.<leaf>` name (e.g. `issues.getIssue`). */
  readonly name: string
  readonly operationId?: string | undefined
  readonly method: OpenApiHttpMethod
  readonly path: string
  readonly summary: string
  readonly description: string
  readonly tags: ReadonlyArray<string>
  readonly parameters: ReadonlyArray<OpenApiParameterSpec>
  readonly requestBody?: OpenApiRequestBodySpec | undefined
  readonly inputSchema: JsonObject
  readonly outputSchema?: JsonObject | undefined
  readonly readOnlyHint: boolean
  readonly destructiveHint: boolean
  readonly idempotentHint: boolean
}

export interface CompiledOpenApiSpec {
  readonly title: string
  readonly version: string
  readonly description?: string | undefined
  readonly baseUrl: string
  readonly operations: ReadonlyArray<CompiledOpenApiOperation>
  readonly skippedCount: number
}

export interface OpenApiCompileOptions {
  /** Override the server base URL (takes precedence over spec `servers[0].url`). */
  readonly baseUrl?: string | undefined
  /** Server template variable overrides for `{var}` in `servers[0].url`. */
  readonly serverVariables?: Readonly<Record<string, string>> | undefined
  /** Optional path prefix / glob allowlist. */
  readonly includePaths?: ReadonlyArray<string> | undefined
  readonly excludePaths?: ReadonlyArray<string> | undefined
  readonly includeTags?: ReadonlyArray<string> | undefined
  readonly includeOperationIds?: ReadonlyArray<string> | undefined
  readonly excludeOperationIds?: ReadonlyArray<string> | undefined
  /** Bound parameter defaults (e.g. Jira `cloudId`) made optional in published schemas. */
  readonly parameterDefaults?: OpenApiParameterDefaults | undefined
  /** Hard cap on compiled operations (default 200). */
  readonly maxOperations?: number | undefined
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

const asString = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined

/** Decode JSON Pointer fragment `#/$defs/Foo` or `#/components/schemas/Foo` into def name. */
const extractDefName = (ref: string): string | undefined => {
  const m = /^#\/(?:\$defs|definitions|components\/schemas)\/([^/]+)$/.exec(ref)
  if (!m) return undefined
  return decodeURIComponent(m[1]!).replace(/~1/g, "/").replace(/~0/g, "~")
}

/** Rewrite `#/components/schemas/X` and `#/definitions/X` to `#/$defs/X` and normalize OpenAPI 3.0 `nullable`. */
const normalizeSchemaNode = (raw: unknown, depth = 0): JsonObject => {
  if (!isRecord(raw) || depth > 24) return { type: "object" }
  if (typeof raw["$ref"] === "string") {
    const defName = extractDefName(raw["$ref"])
    if (defName) return { $ref: `#/$defs/${defName}` }
    return { type: "object" }
  }

  const out: Record<string, JsonValue> = {}
  const nullable = raw["nullable"] === true

  for (const [key, val] of Object.entries(raw)) {
    if (key === "nullable" || key === "xml" || key === "externalDocs" || key === "example" || key.startsWith("x-")) {
      continue
    }
    if (key === "properties" && isRecord(val)) {
      const props: Record<string, JsonValue> = {}
      for (const [pk, pv] of Object.entries(val)) {
        props[pk] = normalizeSchemaNode(pv, depth + 1)
      }
      out["properties"] = props
      continue
    }
    if (key === "items") {
      if (isRecord(val)) out["items"] = normalizeSchemaNode(val, depth + 1)
      continue
    }
    if (key === "additionalProperties") {
      if (typeof val === "boolean") out["additionalProperties"] = val
      else if (isRecord(val)) out["additionalProperties"] = normalizeSchemaNode(val, depth + 1)
      continue
    }
    if ((key === "anyOf" || key === "oneOf" || key === "allOf") && Array.isArray(val)) {
      out[key] = val.map((branch) => normalizeSchemaNode(branch, depth + 1))
      continue
    }
    if (key === "required" && Array.isArray(val)) {
      out["required"] = val.filter((x): x is string => typeof x === "string")
      continue
    }
    if (key === "enum" && Array.isArray(val)) {
      out["enum"] = val.filter(
        (x): x is string | number | boolean | null =>
          typeof x === "string" || typeof x === "number" || typeof x === "boolean" || x === null
      )
      continue
    }
    if (
      typeof val === "string" ||
      typeof val === "number" ||
      typeof val === "boolean" ||
      val === null
    ) {
      out[key] = val
    }
  }

  if (nullable) {
    if (typeof out["type"] === "string" && out["type"] !== "null") {
      out["type"] = [out["type"], "null"]
    } else if (Array.isArray(out["type"]) && !out["type"].includes("null")) {
      out["type"] = [...out["type"], "null"]
    } else if (!out["type"]) {
      return { anyOf: [out, { type: "null" }] }
    }
  }

  return out
}

/** Collect all `#/$defs/<name>` references reachable from a JSON value. */
const collectDefRefs = (value: JsonValue, found = new Set<string>()): Set<string> => {
  if (Array.isArray(value)) {
    for (const item of value) collectDefRefs(item, found)
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key === "$ref" && typeof item === "string") {
        const name = extractDefName(item)
        if (name) found.add(name)
      } else {
        collectDefRefs(item, found)
      }
    }
  }
  return found
}

/**
 * Cycle-safe `$defs` reachability bundler (adapted from `UsefulSoftwareCo/executor`'s `openapi.ts`).
 * Attaches only shared definitions reachable from `schema`.
 */
export const bundleReachableDefs = (
  definitions: Readonly<Record<string, JsonObject>>
): ((schema: JsonObject) => JsonObject) => {
  return (schema: JsonObject): JsonObject => {
    const reached = new Map<string, JsonObject>()
    const pending = [...collectDefRefs(schema)]
    while (pending.length > 0) {
      const name = pending.pop()!
      if (reached.has(name)) continue
      const def = Object.prototype.hasOwnProperty.call(definitions, name)
        ? definitions[name]
        : undefined
      if (!def) continue
      reached.set(name, def)
      for (const next of collectDefRefs(def)) {
        if (!reached.has(next)) pending.push(next)
      }
    }
    if (reached.size === 0) return schema
    const ownDefs = isRecord(schema["$defs"]) ? (schema["$defs"] as JsonObject) : {}
    return {
      ...schema,
      $defs: {
        ...Object.fromEntries(reached),
        ...ownDefs
      }
    }
  }
}

const resolveRefInDoc = (doc: Record<string, unknown>, raw: unknown): Record<string, unknown> | undefined => {
  if (!isRecord(raw)) return undefined
  if (typeof raw["$ref"] !== "string") return raw
  const ref = raw["$ref"]
  if (!ref.startsWith("#/")) return undefined
  const parts = ref
    .slice(2)
    .split("/")
    .map((p) => decodeURIComponent(p).replace(/~1/g, "/").replace(/~0/g, "~"))
  let cur: unknown = doc
  for (const part of parts) {
    if (!isRecord(cur)) return undefined
    cur = cur[part]
  }
  return isRecord(cur) ? cur : undefined
}

const resolveServerUrl = (
  doc: Record<string, unknown>,
  options?: OpenApiCompileOptions
): Effect.Effect<string, OpenApiCompileError> => {
  if (options?.baseUrl && options.baseUrl.trim().length > 0) {
    return Effect.succeed(options.baseUrl.trim().replace(/\/+$/, ""))
  }

  // OpenAPI 3.x servers
  const servers = doc["servers"]
  if (Array.isArray(servers) && servers.length > 0 && isRecord(servers[0])) {
    const rawUrl = asString(servers[0]["url"])
    if (rawUrl) {
      const vars = isRecord(servers[0]["variables"]) ? servers[0]["variables"] : {}
      const expanded = rawUrl.replace(/\{([^}]+)\}/g, (_m, varName: string) => {
        const override = options?.serverVariables?.[varName]
        if (override !== undefined) return override
        const varDef = vars[varName]
        if (isRecord(varDef) && typeof varDef["default"] === "string") return varDef["default"]
        return `{${varName}}`
      })
      return Effect.succeed(expanded.replace(/\/+$/, ""))
    }
  }

  // Swagger 2.0 host + basePath + schemes
  const host = asString(doc["host"])
  if (host) {
    const schemes = Array.isArray(doc["schemes"]) ? doc["schemes"] : []
    const scheme = schemes.includes("https")
      ? "https"
      : typeof schemes[0] === "string"
        ? schemes[0]
        : "https"
    const basePath = typeof doc["basePath"] === "string" ? doc["basePath"] : ""
    return Effect.succeed(`${scheme}://${host}${basePath}`.replace(/\/+$/, ""))
  }

  return Effect.fail(
    new OpenApiCompileError({
      code: "invalid_server",
      message: "OpenAPI document has no resolvable server URL; provide options.baseUrl or servers[0].url."
    })
  )
}

const matchesPathFilter = (path: string, pattern: string): boolean => {
  const clean = pattern.trim()
  if (clean.endsWith("*")) return path.startsWith(clean.slice(0, -1))
  return path === clean || path.startsWith(`${clean}/`)
}

const parameterGroupFor = (paramIn: "path" | "query" | "header"): "path" | "query" | "headers" =>
  paramIn === "header" ? "headers" : paramIn

const buildOperationInputSchema = (
  parameters: ReadonlyArray<OpenApiParameterSpec>,
  requestBody: OpenApiRequestBodySpec | undefined,
  defaults: OpenApiParameterDefaults | undefined,
  bundle: (s: JsonObject) => JsonObject
): JsonObject => {
  const properties: Record<string, JsonValue> = {}
  const required: Array<string> = []

  const groups: ReadonlyArray<{ readonly group: "path" | "query" | "headers"; readonly paramIn: "path" | "query" | "header" }> = [
    { group: "path", paramIn: "path" },
    { group: "query", paramIn: "query" },
    { group: "headers", paramIn: "header" }
  ]

  for (const { group, paramIn } of groups) {
    const groupParams = parameters.filter((p) => p.in === paramIn)
    if (groupParams.length === 0) continue
    const groupProps: Record<string, JsonValue> = {}
    const groupReq: Array<string> = []
    const boundMap = defaults?.[group]
    for (const p of groupParams) {
      const boundVal = boundMap && Object.prototype.hasOwnProperty.call(boundMap, p.name)
        ? boundMap[p.name]
        : undefined
      const baseDesc = p.description
      const desc =
        boundVal !== undefined
          ? `${baseDesc ? `${baseDesc} ` : ""}Optional; defaults to bound connector value.`
          : baseDesc
      groupProps[p.name] = {
        ...p.schema,
        ...(desc ? { description: desc } : {}),
        ...(boundVal !== undefined ? { default: boundVal } : {})
      }
      if (p.required && boundVal === undefined) {
        groupReq.push(p.name)
      }
    }
    properties[group] = {
      type: "object",
      properties: groupProps,
      ...(groupReq.length > 0 ? { required: groupReq } : {})
    }
    if (groupReq.length > 0) required.push(group)
  }

  if (requestBody) {
    properties["body"] = {
      ...requestBody.schema,
      ...(requestBody.description ? { description: requestBody.description } : {})
    }
    if (requestBody.required) required.push("body")
  }

  return bundle({
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {})
  })
}

/**
 * Apply account/mount-bound parameter defaults to a tool input object without mutating caller input.
 * Explicit caller values win unless `forceDefaults` is true (used to enforce scope-jailed defaults).
 */
export const applyParameterDefaults = (
  operation: CompiledOpenApiOperation,
  rawInput: Record<string, unknown>,
  defaults: OpenApiParameterDefaults | undefined,
  forceDefaults = false
): Record<string, unknown> => {
  if (!defaults) return rawInput
  const out: Record<string, unknown> = { ...rawInput }
  for (const param of operation.parameters) {
    const group = parameterGroupFor(param.in)
    const boundGroup = defaults[group]
    if (!boundGroup || !Object.prototype.hasOwnProperty.call(boundGroup, param.name)) continue
    const boundVal = boundGroup[param.name]
    const existingGroup = isRecord(out[group]) ? { ...(out[group] as Record<string, unknown>) } : {}
    if (forceDefaults || existingGroup[param.name] === undefined) {
      existingGroup[param.name] = boundVal
    }
    out[group] = existingGroup
  }
  return out
}

/**
 * Enforce `ConnectorAccessMode` on compiled OpenAPI operations.
 * `read_only` strictly removes all mutating HTTP operations.
 */
export const filterOperationsForAccessMode = (
  operations: ReadonlyArray<CompiledOpenApiOperation>,
  accessMode: ConnectorAccessMode
): ReadonlyArray<CompiledOpenApiOperation> => {
  if (accessMode === "read_only") {
    return operations.filter((op) => op.readOnlyHint)
  }
  return operations
}

/**
 * Compile a raw OpenAPI 2.0 / 3.0 / 3.1 document (JSON object or JSON string) into
 * typed, self-contained `CompiledOpenApiOperation` entries.
 */
export const compileOpenApiSpec = (
  rawDocument: unknown,
  options?: OpenApiCompileOptions
): Effect.Effect<CompiledOpenApiSpec, OpenApiCompileError> =>
  Effect.gen(function*() {
    let docUnknown = rawDocument
    if (typeof docUnknown === "string") {
      try {
        docUnknown = JSON.parse(docUnknown)
      } catch (err) {
        return yield* Effect.fail(
          new OpenApiCompileError({
            code: "invalid_document",
            message: `Invalid OpenAPI JSON string: ${err instanceof Error ? err.message : String(err)}`
          })
        )
      }
    }
    if (!isRecord(docUnknown)) {
      return yield* Effect.fail(
        new OpenApiCompileError({
          code: "invalid_document",
          message: "OpenAPI document must be a JSON object."
        })
      )
    }
    const doc = docUnknown
    const pathsObj = doc["paths"]
    if (!isRecord(pathsObj)) {
      return yield* Effect.fail(
        new OpenApiCompileError({
          code: "invalid_document",
          message: "OpenAPI document is missing a valid 'paths' object."
        })
      )
    }

    const baseUrl = yield* resolveServerUrl(doc, options)
    const info = isRecord(doc["info"]) ? doc["info"] : {}
    const title = asString(info["title"]) ?? "OpenAPI Service"
    const version = asString(info["version"]) ?? "1.0.0"
    const description = asString(info["description"])

    // Collect shared definitions from OpenAPI 3 `components.schemas` and Swagger 2 `definitions`
    const rawDefs: Record<string, JsonObject> = {}
    const components = isRecord(doc["components"]) ? doc["components"] : undefined
    const compSchemas = components && isRecord(components["schemas"]) ? components["schemas"] : undefined
    const sw2Defs = isRecord(doc["definitions"]) ? doc["definitions"] : undefined
    for (const source of [sw2Defs, compSchemas]) {
      if (!source) continue
      for (const [name, schemaRaw] of Object.entries(source)) {
        rawDefs[name] = normalizeSchemaNode(schemaRaw)
      }
    }
    const bundle = bundleReachableDefs(rawDefs)

    const maxOps = Math.max(1, Math.min(500, options?.maxOperations ?? 200))
    const includeTags = options?.includeTags
      ? new Set(options.includeTags.map((t) => t.toLowerCase()))
      : undefined
    const includeOpIds = options?.includeOperationIds
      ? new Set(options.includeOperationIds)
      : undefined
    const excludeOpIds = options?.excludeOperationIds
      ? new Set(options.excludeOperationIds)
      : undefined

    interface RawCollectedOp {
      readonly operationId: string | undefined
      readonly tag: string | undefined
      readonly method: OpenApiHttpMethod
      readonly path: string
      readonly summary: string
      readonly description: string
      readonly tags: ReadonlyArray<string>
      readonly parameters: ReadonlyArray<OpenApiParameterSpec>
      readonly requestBody?: OpenApiRequestBodySpec | undefined
      readonly inputSchema: JsonObject
      readonly outputSchema?: JsonObject | undefined
      readonly readOnlyHint: boolean
      readonly destructiveHint: boolean
      readonly idempotentHint: boolean
    }

    const collected: Array<RawCollectedOp> = []
    let skippedCount = 0

    for (const [rawPath, pathItemRaw] of Object.entries(pathsObj)) {
      if (!rawPath.startsWith("/")) {
        skippedCount += 1
        continue
      }
      if (
        options?.includePaths &&
        options.includePaths.length > 0 &&
        !options.includePaths.some((p) => matchesPathFilter(rawPath, p))
      ) {
        skippedCount += 1
        continue
      }
      if (
        options?.excludePaths &&
        options.excludePaths.some((p) => matchesPathFilter(rawPath, p))
      ) {
        skippedCount += 1
        continue
      }
      const pathItem = resolveRefInDoc(doc, pathItemRaw)
      if (!pathItem) continue

      const pathLevelParams = Array.isArray(pathItem["parameters"]) ? pathItem["parameters"] : []

      for (const method of OPENAPI_HTTP_METHODS) {
        const opRaw = pathItem[method.toLowerCase()]
        if (!isRecord(opRaw)) continue

        const operationId = asString(opRaw["operationId"])
        const tags = Array.isArray(opRaw["tags"])
          ? opRaw["tags"].filter((t): t is string => typeof t === "string" && t.trim().length > 0)
          : []

        if (includeTags && !tags.some((t) => includeTags.has(t.toLowerCase()))) {
          skippedCount += 1
          continue
        }
        if (includeOpIds && (!operationId || !includeOpIds.has(operationId))) {
          skippedCount += 1
          continue
        }
        if (excludeOpIds && operationId && excludeOpIds.has(operationId)) {
          skippedCount += 1
          continue
        }

        if (collected.length >= maxOps) {
          skippedCount += 1
          continue
        }

        // Merge path-level and operation-level parameters (operation-level wins by name+in)
        const opParamsRaw = Array.isArray(opRaw["parameters"]) ? opRaw["parameters"] : []
        const paramMap = new Map<string, OpenApiParameterSpec>()
        let swagger2Body: OpenApiRequestBodySpec | undefined

        for (const pRaw of [...pathLevelParams, ...opParamsRaw]) {
          const pObj = resolveRefInDoc(doc, pRaw)
          if (!pObj) continue
          const pName = asString(pObj["name"])
          const pIn = asString(pObj["in"])
          if (!pName || !pIn) continue
          if (pIn === "body") {
            const bodySchema = normalizeSchemaNode(pObj["schema"])
            swagger2Body = {
              required: pObj["required"] === true,
              mediaType: "application/json",
              ...(asString(pObj["description"]) ? { description: asString(pObj["description"]) } : {}),
              schema: bodySchema
            }
            continue
          }
          if (pIn !== "path" && pIn !== "query" && pIn !== "header") continue
          // Skip Authorization header parameter since connector auth injects it
          if (pIn === "header" && pName.toLowerCase() === "authorization") continue
          const schemaObj = isRecord(pObj["schema"])
            ? normalizeSchemaNode(pObj["schema"])
            : normalizeSchemaNode({ type: typeof pObj["type"] === "string" ? pObj["type"] : "string" })
          paramMap.set(`${pIn}:${pName}`, {
            name: pName,
            in: pIn,
            required: pIn === "path" || pObj["required"] === true,
            ...(asString(pObj["description"]) ? { description: asString(pObj["description"]) } : {}),
            schema: schemaObj
          })
        }

        // OpenAPI 3 requestBody
        let requestBody: OpenApiRequestBodySpec | undefined = swagger2Body
        if (opRaw["requestBody"] !== undefined) {
          const rbObj = resolveRefInDoc(doc, opRaw["requestBody"])
          if (rbObj && isRecord(rbObj["content"])) {
            const content = rbObj["content"]
            const jsonEntry =
              Object.entries(content).find(([mt]) => mt.toLowerCase().includes("json")) ??
              Object.entries(content).find(([mt]) => mt.toLowerCase().includes("x-www-form-urlencoded")) ??
              Object.entries(content)[0]
            if (jsonEntry && isRecord(jsonEntry[1])) {
              requestBody = {
                required: rbObj["required"] === true,
                mediaType: jsonEntry[0],
                ...(asString(rbObj["description"]) ? { description: asString(rbObj["description"]) } : {}),
                schema: normalizeSchemaNode(jsonEntry[1]["schema"])
              }
            }
          }
        }

        // Extract 2xx JSON response schema if declared
        let outputSchema: JsonObject | undefined
        if (isRecord(opRaw["responses"])) {
          const responses = opRaw["responses"]
          const okKey = ["200", "201", "202", "2XX", "default"].find((k) => responses[k] !== undefined)
          if (okKey) {
            const respObj = resolveRefInDoc(doc, responses[okKey])
            if (respObj) {
              if (isRecord(respObj["content"])) {
                const jsonResp = Object.entries(respObj["content"]).find(([mt]) =>
                  mt.toLowerCase().includes("json")
                )
                if (jsonResp && isRecord(jsonResp[1]) && jsonResp[1]["schema"] !== undefined) {
                  outputSchema = bundle(normalizeSchemaNode(jsonResp[1]["schema"]))
                }
              } else if (respObj["schema"] !== undefined) {
                outputSchema = bundle(normalizeSchemaNode(respObj["schema"]))
              }
            }
          }
        }

        const parameters = Array.from(paramMap.values())
        const inputSchema = buildOperationInputSchema(
          parameters,
          requestBody,
          options?.parameterDefaults,
          bundle
        )
        const readOnlyHint = isOpenApiReadMethod(method)
        const summary = asString(opRaw["summary"]) ?? `${method} ${rawPath}`
        const opDescription = asString(opRaw["description"]) ?? summary

        collected.push({
          operationId,
          tag: tags[0],
          method,
          path: rawPath,
          summary,
          description: opDescription,
          tags,
          parameters,
          ...(requestBody ? { requestBody } : {}),
          inputSchema,
          ...(outputSchema ? { outputSchema } : {}),
          readOnlyHint,
          destructiveHint: method === "DELETE",
          idempotentHint: readOnlyHint || method === "PUT" || method === "DELETE"
        })
      }
    }

    if (collected.length === 0) {
      return yield* Effect.fail(
        new OpenApiCompileError({
          code: "no_operations",
          message: "No OpenAPI operations matched the compiler filters."
        })
      )
    }

    const planned = planOperationNames(collected)
    const operations: ReadonlyArray<CompiledOpenApiOperation> = planned.map((p) => ({
      name: p.name,
      ...(p.operationId ? { operationId: p.operationId } : {}),
      method: p.method,
      path: p.path,
      summary: p.summary,
      description: p.description,
      tags: p.tags,
      parameters: p.parameters,
      ...(p.requestBody ? { requestBody: p.requestBody } : {}),
      inputSchema: p.inputSchema,
      ...(p.outputSchema ? { outputSchema: p.outputSchema } : {}),
      readOnlyHint: p.readOnlyHint,
      destructiveHint: p.destructiveHint,
      idempotentHint: p.idempotentHint
    }))

    return {
      title,
      version,
      ...(description ? { description } : {}),
      baseUrl,
      operations,
      skippedCount
    }
  })
