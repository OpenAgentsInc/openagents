/**
 * Deterministic Offline Workspace SDK Code Generator (`openagents sdk generate` / `oa-pro sdk generate`, `#14529`)
 * and `#authority` policy mirror (`apps/cli/sdk-rules.coax`).
 *
 * Consumes `/api/v1/catalog/export` (`ActionCatalogExportResponse` or `{ actions }`) with zero network calls
 * required in offline `--catalog` mode, emitting strict zero-dependency TypeScript (`workspace-client.ts`)
 * and Python 3.11+ (`workspace_client.py`) clients with deterministic SHA-256 drift verification (`--check`).
 */
import {
  type ActionCatalogEntry,
  canonicalJsonStringify
} from "./action-catalog.ts"
import { sha256Hex } from "./sha256.ts"

export type SdkTargetLanguage = "ts" | "py"

export interface SdkCatalogWireEntry {
  readonly name: string
  readonly version: number
  readonly description: string
  readonly effect: string
  readonly idempotency: string
  readonly inputSchema?: unknown | undefined
  readonly outputSchema?: unknown | undefined
  readonly input_schema?: unknown | undefined
  readonly output_schema?: unknown | undefined
}

export type SdkCatalogInputEntry = ActionCatalogEntry | SdkCatalogWireEntry

const resolveInputSchema = (entry: SdkCatalogInputEntry): unknown =>
  entry.inputSchema !== undefined
    ? entry.inputSchema
    : (entry as SdkCatalogWireEntry).input_schema

const resolveOutputSchema = (entry: SdkCatalogInputEntry): unknown =>
  entry.outputSchema !== undefined
    ? entry.outputSchema
    : (entry as SdkCatalogWireEntry).output_schema

export interface GeneratedSdkFile {
  readonly fileName: string
  readonly content: string
  readonly catalogSha256: string
  readonly actionCount: number
}

const TS_RESERVED = new Set([
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "new",
  "null",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield"
])

const PY_RESERVED = new Set([
  "False",
  "None",
  "True",
  "and",
  "as",
  "assert",
  "async",
  "await",
  "break",
  "class",
  "continue",
  "def",
  "del",
  "elif",
  "else",
  "except",
  "finally",
  "for",
  "from",
  "global",
  "if",
  "import",
  "in",
  "is",
  "lambda",
  "nonlocal",
  "not",
  "or",
  "pass",
  "raise",
  "return",
  "try",
  "while",
  "with",
  "yield"
])

export const parseSdkTargetLanguage = (raw: string): SdkTargetLanguage | null => {
  const norm = raw.trim().toLowerCase()
  if (norm === "ts" || norm === "typescript") return "ts"
  if (norm === "py" || norm === "python") return "py"
  return null
}

export const selectSdkCatalogSource = (params: {
  readonly hasCatalogFlag: boolean
  readonly hasExplicitOriginFlag: boolean
  readonly hasDefaultOrigin: boolean
}): "file" | "origin" | "conflict" | "missing" => {
  if (params.hasCatalogFlag && params.hasExplicitOriginFlag) return "conflict"
  if (params.hasCatalogFlag) return "file"
  if (params.hasExplicitOriginFlag || params.hasDefaultOrigin) return "origin"
  return "missing"
}

export const hasDotDotPathSegment = (p: string): boolean => {
  const parts = p.split(/[\\/]/)
  return parts.some((seg) => seg === "..")
}

export const admitSdkOutputDirectory = (outDir: string, confineCwd: boolean): boolean => {
  if (outDir.length < 1 || outDir.length > 512) return false
  for (let i = 0; i < outDir.length; i += 1) {
    const code = outDir.charCodeAt(i)
    if (code < 32 || code === 127) return false
  }
  if (confineCwd) {
    if (outDir.startsWith("/") || outDir.startsWith("\\")) return false
    if (hasDotDotPathSegment(outDir)) return false
  }
  return true
}

export const evaluateSdkCheckExitCode = (params: {
  readonly fileExists: boolean
  readonly digestMatches: boolean
  readonly bytesMatch: boolean
}): 0 | 1 => (params.fileExists && params.digestMatches && params.bytesMatch ? 0 : 1)

const toCamelCase = (snakeOrDots: string): string => {
  const parts = snakeOrDots
    .split(/[._-]+/)
    .filter((p) => p.length > 0)
  if (parts.length === 0) return "action"
  const head = parts[0]!.toLowerCase()
  const tail = parts
    .slice(1)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase())
    .join("")
  const merged = `${head}${tail}`
  const safeStart = /^[0-9]/.test(merged) ? `_${merged}` : merged
  return TS_RESERVED.has(safeStart) ? `${safeStart}_` : safeStart
}

const toPascalCase = (raw: string): string => {
  const camel = toCamelCase(raw)
  const clean = camel.endsWith("_") ? camel.slice(0, -1) : camel
  return clean.charAt(0).toUpperCase() + clean.slice(1)
}

const toSnakeCase = (dotsOrCamel: string): string => {
  const snake = dotsOrCamel
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[.-]+/g, "_")
    .replace(/[^a-zA-Z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase()
  const base = snake.length > 0 ? snake : "action"
  const safeStart = /^[0-9]/.test(base) ? `_${base}` : base
  return PY_RESERVED.has(safeStart) ? `${safeStart}_` : safeStart
}

const splitActionDomainAndVerb = (
  actionName: string
): { readonly domainRaw: string; readonly verbRaw: string } => {
  const stripped = actionName.startsWith("openagents.")
    ? actionName.slice("openagents.".length)
    : actionName
  const lastDot = stripped.lastIndexOf(".")
  if (lastDot <= 0) {
    return { domainRaw: "core", verbRaw: stripped }
  }
  return {
    domainRaw: stripped.slice(0, lastDot),
    verbRaw: stripped.slice(lastDot + 1)
  }
}

const isObjRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

const renderTsTypeFromJsonSchema = (schema: unknown, depth = 0): string => {
  if (depth > 5 || !isObjRecord(schema)) return "Record<string, unknown>"
  if (Object.prototype.hasOwnProperty.call(schema, "const")) {
    return JSON.stringify(schema["const"])
  }
  if (Array.isArray(schema["enum"]) && schema["enum"].length > 0) {
    return schema["enum"].map((v) => JSON.stringify(v)).join(" | ")
  }
  const t = schema["type"]
  if (Array.isArray(t)) {
    return t
      .map((sub) => renderTsTypeFromJsonSchema({ ...schema, type: sub }, depth + 1))
      .join(" | ")
  }
  if (t === "string") return "string"
  if (t === "number" || t === "integer") return "number"
  if (t === "boolean") return "boolean"
  if (t === "null") return "null"
  if (t === "array") {
    const itemType = schema["items"]
      ? renderTsTypeFromJsonSchema(schema["items"], depth + 1)
      : "unknown"
    return `ReadonlyArray<${itemType}>`
  }
  if (t === "object" || isObjRecord(schema["properties"]) || Array.isArray(schema["required"])) {
    const props = isObjRecord(schema["properties"]) ? schema["properties"] : {}
    const reqList = Array.isArray(schema["required"])
      ? schema["required"].filter((k): k is string => typeof k === "string")
      : []
    const reqSet = new Set(reqList)
    const allKeys = Array.from(new Set([...Object.keys(props), ...reqList])).sort()
    const allowExtra = schema["additionalProperties"] !== false
    if (allKeys.length === 0) {
      return "Readonly<Record<string, unknown>>"
    }
    const lines: Array<string> = []
    for (const k of allKeys) {
      const propSchema = Object.prototype.hasOwnProperty.call(props, k) ? props[k] : undefined
      const propTs = propSchema
        ? renderTsTypeFromJsonSchema(propSchema, depth + 1)
        : "unknown"
      const safeKey = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) ? k : JSON.stringify(k)
      if (reqSet.has(k)) {
        lines.push(`readonly ${safeKey}: ${propTs}`)
      } else {
        lines.push(`readonly ${safeKey}?: ${propTs} | undefined`)
      }
    }
    if (allowExtra) {
      lines.push("readonly [key: string]: unknown")
    }
    return `{ ${lines.join("; ")} }`
  }
  return "unknown"
}

const renderPyTypeFromJsonSchema = (schema: unknown, depth = 0): string => {
  if (depth > 4 || !isObjRecord(schema)) return "dict[str, Any]"
  if (Array.isArray(schema["enum"]) && schema["enum"].length > 0) {
    const allPrims = schema["enum"].every(
      (v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean"
    )
    if (allPrims) {
      const lits = schema["enum"]
        .map((v) =>
          typeof v === "boolean" ? (v ? "True" : "False") : JSON.stringify(v)
        )
        .join(", ")
      return `Literal[${lits}]`
    }
  }
  const t = schema["type"]
  if (t === "string") return "str"
  if (t === "integer") return "int"
  if (t === "number") return "float | int"
  if (t === "boolean") return "bool"
  if (t === "null") return "None"
  if (t === "array") {
    const inner = schema["items"]
      ? renderPyTypeFromJsonSchema(schema["items"], depth + 1)
      : "Any"
    return `list[${inner}]`
  }
  if (t === "object" || isObjRecord(schema["properties"])) {
    return "dict[str, Any]"
  }
  return "Any"
}

export const computeCatalogDigestHex = (
  actions: ReadonlyArray<SdkCatalogInputEntry>
): { readonly sorted: ReadonlyArray<SdkCatalogInputEntry>; readonly sha256: string } => {
  const sorted = [...actions].sort((a, b) =>
    a.name === b.name ? a.version - b.version : a.name.localeCompare(b.name)
  )
  const canonical = canonicalJsonStringify(
    sorted.map((a) => ({
      name: a.name,
      version: a.version,
      effect: a.effect,
      idempotency: a.idempotency,
      input_schema: resolveInputSchema(a) ?? null,
      output_schema: resolveOutputSchema(a) ?? null
    }))
  )
  return {
    sorted,
    sha256: sha256Hex(canonical)
  }
}

export const generateWorkspaceSdk = (params: {
  readonly actions: ReadonlyArray<SdkCatalogInputEntry>
  readonly lang: SdkTargetLanguage
}): GeneratedSdkFile => {
  const { sorted, sha256 } = computeCatalogDigestHex(params.actions)
  if (params.lang === "ts") {
    return {
      fileName: "workspace-client.ts",
      content: renderTypeScriptSdk(sorted, sha256),
      catalogSha256: sha256,
      actionCount: sorted.length
    }
  }
  return {
    fileName: "workspace_client.py",
    content: renderPythonSdk(sorted, sha256),
    catalogSha256: sha256,
    actionCount: sorted.length
  }
}

const renderTypeScriptSdk = (
  actions: ReadonlyArray<SdkCatalogInputEntry>,
  catalogSha256: string
): string => {
  const lines: Array<string> = [
    "// AUTO-GENERATED BY `openagents sdk generate --lang ts` — DO NOT EDIT BY HAND.",
    `// @openagents-catalog-sha256: ${catalogSha256}`,
    `// @openagents-action-count: ${actions.length}`,
    "",
    'export type ActionScopeKind = "account" | "team" | "project"',
    "",
    "export interface WorkspaceInvokeOptions {",
    "  readonly scope?: ActionScopeKind | undefined",
    "  readonly scopeId?: string | undefined",
    "  readonly version?: number | undefined",
    "  readonly idempotencyKey?: string | undefined",
    "  readonly expectedRevision?: number | undefined",
    "  readonly query?: Readonly<Record<string, unknown>> | undefined",
    "  readonly preferPost?: boolean | undefined",
    "}",
    "",
    "export interface WorkspaceInvokeEnvelope<T = Record<string, unknown>> {",
    "  readonly request_id: string",
    "  readonly action: string",
    "  readonly version: number",
    "  readonly result: T",
    "}",
    "",
    "export interface OpenAgentsWorkspaceClientConfig {",
    "  readonly origin: string",
    "  readonly bearerToken?: string | undefined",
    "  readonly defaultScope?: ActionScopeKind | undefined",
    "  readonly defaultScopeId?: string | undefined",
    "  readonly fetchImpl?: typeof fetch | undefined",
    "  readonly timeoutMs?: number | undefined",
    "}",
    ""
  ]

  const inputTypeEntries: Array<string> = []
  const outputTypeEntries: Array<string> = []
  const metaEntries: Array<string> = []
  const domainGroups = new Map<
    string,
    Array<{
      readonly methodName: string
      readonly action: SdkCatalogInputEntry
      readonly inputTypeName: string
      readonly outputTypeName: string
    }>
  >()

  for (const act of actions) {
    const { domainRaw, verbRaw } = splitActionDomainAndVerb(act.name)
    const domainProp = toCamelCase(domainRaw)
    const methodBase = toCamelCase(verbRaw)
    const typeStem = toPascalCase(`${domainRaw}_${verbRaw}_v${act.version}`)
    const inputTypeName = `${typeStem}Input`
    const outputTypeName = `${typeStem}Output`
    const rawInSchema = resolveInputSchema(act)
    const rawOutSchema = resolveOutputSchema(act)
    const inputTs = renderTsTypeFromJsonSchema(rawInSchema)
    const outputTs = rawOutSchema
      ? renderTsTypeFromJsonSchema(rawOutSchema)
      : "Record<string, unknown>"

    lines.push(`/** ${act.name} (v${act.version}, effect=${act.effect}, idempotency=${act.idempotency}): ${act.description.replace(/\*\//g, "* /")} */`)
    lines.push(`export type ${inputTypeName} = ${inputTs}`)
    lines.push(`export type ${outputTypeName} = ${outputTs}`)
    lines.push("")

    inputTypeEntries.push(`  readonly ${JSON.stringify(act.name)}: ${inputTypeName}`)
    outputTypeEntries.push(`  readonly ${JSON.stringify(act.name)}: ${outputTypeName}`)
    metaEntries.push(
      `  ${JSON.stringify(act.name)}: { version: ${act.version}, effect: ${JSON.stringify(act.effect)}, idempotency: ${JSON.stringify(act.idempotency)} }`
    )

    const bucket = domainGroups.get(domainProp) ?? []
    const collision = bucket.some((b) => b.methodName === methodBase)
    const methodName = collision ? `${methodBase}V${act.version}` : methodBase
    bucket.push({ methodName, action: act, inputTypeName, outputTypeName })
    domainGroups.set(domainProp, bucket)
  }

  lines.push("export interface WorkspaceActionInputMap {")
  lines.push(...inputTypeEntries)
  lines.push("}")
  lines.push("")
  lines.push("export interface WorkspaceActionOutputMap {")
  lines.push(...outputTypeEntries)
  lines.push("}")
  lines.push("")
  lines.push("const ACTION_META: Readonly<Record<string, { readonly version: number; readonly effect: string; readonly idempotency: string }>> = {")
  lines.push(metaEntries.join(",\n"))
  lines.push("}")
  lines.push("")
  lines.push("export class WorkspaceActionError extends Error {")
  lines.push("  readonly status: number")
  lines.push("  readonly code: string")
  lines.push("  readonly details: Readonly<Record<string, unknown>>")
  lines.push("  constructor(status: number, code: string, message: string, details: Readonly<Record<string, unknown>> = {}) {")
  lines.push("    super(message)")
  lines.push('    this.name = "WorkspaceActionError"')
  lines.push("    this.status = status")
  lines.push("    this.code = code")
  lines.push("    this.details = details")
  lines.push("  }")
  lines.push("}")
  lines.push("")
  lines.push("export const createOpenAgentsWorkspaceClient = (config: OpenAgentsWorkspaceClientConfig) => {")
  lines.push('  const baseOrigin = config.origin.trim().replace(/\\/+$/, "")')
  lines.push("  const fetchFn = config.fetchImpl ?? globalThis.fetch")
  lines.push("  const timeoutMs = config.timeoutMs ?? 15_000")
  lines.push("")
  lines.push("  const invoke = async <K extends keyof WorkspaceActionInputMap>(")
  lines.push("    action: K,")
  lines.push("    input: WorkspaceActionInputMap[K],")
  lines.push("    opts: WorkspaceInvokeOptions = {}")
  lines.push("  ): Promise<WorkspaceInvokeEnvelope<WorkspaceActionOutputMap[K]>> => {")
  lines.push("    const meta = ACTION_META[action as string]")
  lines.push('    const scope = opts.scope ?? config.defaultScope ?? "account"')
  lines.push('    const scopeId = opts.scopeId ?? config.defaultScopeId ?? "self"')
  lines.push("    const version = opts.version ?? meta?.version ?? 1")
  lines.push("    const headers: Record<string, string> = {}")
  lines.push("    if (config.bearerToken) headers[\"authorization\"] = `Bearer ${config.bearerToken}`")
  lines.push("    const payloadInput: Record<string, unknown> = {")
  lines.push("      ...(input as Record<string, unknown>),")
  lines.push("      ...(opts.expectedRevision !== undefined ? { expected_revision: opts.expectedRevision } : {})")
  lines.push("    }")
  lines.push('    const canGet = !opts.preferPost && opts.idempotencyKey === undefined && meta?.idempotency === "no_side_effects"')
  lines.push("    if (canGet) {")
  lines.push("      const encodedInput = encodeURIComponent(JSON.stringify(payloadInput))")
  lines.push("      const getUrl = `${baseOrigin}/api/v1/invoke/${encodeURIComponent(scope)}/${encodeURIComponent(scopeId)}/v${version}/${encodeURIComponent(action as string)}?input=${encodedInput}`")
  lines.push("      if (getUrl.length <= 8192) {")
  lines.push("        const res = await fetchFn(getUrl, { method: \"GET\", headers, signal: AbortSignal.timeout(timeoutMs) })")
  lines.push("        const json = (await res.json()) as Record<string, any>")
  lines.push("        if (!res.ok) {")
  lines.push('          throw new WorkspaceActionError(res.status, String(json?.error?.code ?? "invoke_failed"), String(json?.error?.message ?? res.statusText), json?.error?.details ?? {})')
  lines.push("        }")
  lines.push("        return json as WorkspaceInvokeEnvelope<WorkspaceActionOutputMap[K]>")
  lines.push("      }")
  lines.push("    }")
  lines.push('    headers["content-type"] = "application/json"')
  lines.push("    const res = await fetchFn(`${baseOrigin}/api/v1/invoke`, {")
  lines.push('      method: "POST",')
  lines.push("      headers,")
  lines.push("      body: JSON.stringify({")
  lines.push("        action,")
  lines.push("        scope,")
  lines.push("        scope_id: scopeId,")
  lines.push("        input: payloadInput,")
  lines.push("        options: {")
  lines.push("          version,")
  lines.push("          ...(opts.idempotencyKey !== undefined ? { idempotency_key: opts.idempotencyKey } : {}),")
  lines.push("          ...(opts.query !== undefined ? { query: opts.query } : {})")
  lines.push("        }")
  lines.push("      }),")
  lines.push("      signal: AbortSignal.timeout(timeoutMs)")
  lines.push("    })")
  lines.push("    const json = (await res.json()) as Record<string, any>")
  lines.push("    if (!res.ok) {")
  lines.push('      throw new WorkspaceActionError(res.status, String(json?.error?.code ?? "invoke_failed"), String(json?.error?.message ?? res.statusText), json?.error?.details ?? {})')
  lines.push("    }")
  lines.push("    return json as WorkspaceInvokeEnvelope<WorkspaceActionOutputMap[K]>")
  lines.push("  }")
  lines.push("")
  lines.push("  return {")
  lines.push("    invoke,")

  const sortedDomains = Array.from(domainGroups.keys()).sort()
  for (const dom of sortedDomains) {
    const methods = domainGroups.get(dom)!
    lines.push(`    ${dom}: {`)
    for (const m of methods) {
      lines.push(
        `      ${m.methodName}: (input: ${m.inputTypeName}, opts?: WorkspaceInvokeOptions) => invoke(${JSON.stringify(m.action.name)}, input, opts),`
      )
    }
    lines.push("    },")
  }
  lines.push("  }")
  lines.push("}")
  lines.push("")
  return lines.join("\n")
}

const renderPythonSdk = (
  actions: ReadonlyArray<SdkCatalogInputEntry>,
  catalogSha256: string
): string => {
  const lines: Array<string> = [
    "# AUTO-GENERATED BY `openagents sdk generate --lang py` — DO NOT EDIT BY HAND.",
    `# @openagents-catalog-sha256: ${catalogSha256}`,
    `# @openagents-action-count: ${actions.length}`,
    "from __future__ import annotations",
    "",
    "import json",
    "import urllib.error",
    "import urllib.parse",
    "import urllib.request",
    "from typing import Any, Literal, NotRequired, TypedDict",
    "",
    "ActionScopeKind = Literal[\"account\", \"team\", \"project\"]",
    "",
    "class WorkspaceActionError(Exception):",
    "    def __init__(self, status: int, code: str, message: str, details: dict[str, Any] | None = None) -> None:",
    "        super().__init__(message)",
    "        self.status = status",
    "        self.code = code",
    "        self.details = details or {}",
    ""
  ]

  const metaEntries: Array<string> = []
  const domainGroups = new Map<
    string,
    Array<{
      readonly methodName: string
      readonly action: SdkCatalogInputEntry
      readonly typedDictName: string | null
    }>
  >()

  for (const act of actions) {
    const { domainRaw, verbRaw } = splitActionDomainAndVerb(act.name)
    const domSnake = toSnakeCase(domainRaw)
    const verbSnake = toSnakeCase(verbRaw)
    const classStem = toPascalCase(`${domainRaw}_${verbRaw}_v${act.version}`)

    let typedDictName: string | null = null
    const rawInSchema = resolveInputSchema(act)
    if (isObjRecord(rawInSchema)) {
      const props = isObjRecord(rawInSchema["properties"])
        ? rawInSchema["properties"]
        : {}
      const reqList = Array.isArray(rawInSchema["required"])
        ? rawInSchema["required"].filter((k: unknown): k is string => typeof k === "string")
        : []
      const allKeys = Array.from(new Set([...Object.keys(props), ...reqList])).sort()
      const validIdentKeys = allKeys.filter((k) =>
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k) && !PY_RESERVED.has(k)
      )
      if (validIdentKeys.length > 0 && validIdentKeys.length === allKeys.length) {
        typedDictName = `${classStem}Input`
        const reqSet = new Set(reqList)
        lines.push(`class ${typedDictName}(TypedDict, total=False):`)
        for (const k of validIdentKeys) {
          const pyType = Object.prototype.hasOwnProperty.call(props, k)
            ? renderPyTypeFromJsonSchema(props[k])
            : "Any"
          const wrapped = reqSet.has(k) ? pyType : `NotRequired[${pyType}]`
          lines.push(`    ${k}: ${wrapped}`)
        }
        lines.push("")
      }
    }

    metaEntries.push(
      `    ${JSON.stringify(act.name)}: {"version": ${act.version}, "effect": ${JSON.stringify(act.effect)}, "idempotency": ${JSON.stringify(act.idempotency)}},`
    )

    const bucket = domainGroups.get(domSnake) ?? []
    const collision = bucket.some((b) => b.methodName === verbSnake)
    const methodName = collision ? `${verbSnake}_v${act.version}` : verbSnake
    bucket.push({ methodName, action: act, typedDictName })
    domainGroups.set(domSnake, bucket)
  }

  lines.push("_ACTION_META: dict[str, dict[str, Any]] = {")
  lines.push(...metaEntries)
  lines.push("}")
  lines.push("")

  const sortedDomains = Array.from(domainGroups.keys()).sort()
  for (const dom of sortedDomains) {
    const domClass = `_${toPascalCase(dom)}Domain`
    lines.push(`class ${domClass}:`)
    lines.push("    def __init__(self, client: OpenAgentsWorkspaceClient) -> None:")
    lines.push("        self._client = client")
    lines.push("")
    for (const m of domainGroups.get(dom)!) {
      const paramType = m.typedDictName ? `${m.typedDictName} | dict[str, Any]` : "dict[str, Any]"
      lines.push(
        `    def ${m.methodName}(self, input_data: ${paramType} | None = None, *, scope: ActionScopeKind | None = None, scope_id: str | None = None, idempotency_key: str | None = None, expected_revision: int | None = None) -> dict[str, Any]:`
      )
      lines.push(
        `        return self._client.invoke(${JSON.stringify(m.action.name)}, dict(input_data or {}), scope=scope, scope_id=scope_id, idempotency_key=idempotency_key, expected_revision=expected_revision)`
      )
      lines.push("")
    }
  }

  lines.push("class OpenAgentsWorkspaceClient:")
  lines.push(
    "    def __init__(self, origin: str, *, bearer_token: str | None = None, default_scope: ActionScopeKind = \"account\", default_scope_id: str = \"self\", timeout_seconds: float = 15.0) -> None:"
  )
  lines.push("        self._origin = origin.strip().rstrip(\"/\")")
  lines.push("        self._bearer_token = bearer_token")
  lines.push("        self._default_scope: ActionScopeKind = default_scope")
  lines.push("        self._default_scope_id = default_scope_id")
  lines.push("        self._timeout = timeout_seconds")
  for (const dom of sortedDomains) {
    const domClass = `_${toPascalCase(dom)}Domain`
    lines.push(`        self.${dom} = ${domClass}(self)`)
  }
  lines.push("")
  lines.push(
    "    def invoke(self, action: str, input_data: dict[str, Any] | None = None, *, scope: ActionScopeKind | None = None, scope_id: str | None = None, version: int | None = None, idempotency_key: str | None = None, expected_revision: int | None = None, prefer_post: bool = False) -> dict[str, Any]:"
  )
  lines.push("        meta = _ACTION_META.get(action, {})")
  lines.push("        eff_scope = scope or self._default_scope")
  lines.push("        eff_scope_id = scope_id or self._default_scope_id")
  lines.push("        eff_ver = int(version if version is not None else meta.get(\"version\", 1))")
  lines.push("        payload = dict(input_data or {})")
  lines.push("        if expected_revision is not None:")
  lines.push("            payload[\"expected_revision\"] = expected_revision")
  lines.push("        headers: dict[str, str] = {}")
  lines.push("        if self._bearer_token:")
  lines.push("            headers[\"Authorization\"] = f\"Bearer {self._bearer_token}\"")
  lines.push("        if not prefer_post and idempotency_key is None and meta.get(\"idempotency\") == \"no_side_effects\":")
  lines.push("            enc = urllib.parse.quote(json.dumps(payload, separators=(\",\", \":\")), safe=\"\")")
  lines.push("            get_url = f\"{self._origin}/api/v1/invoke/{urllib.parse.quote(eff_scope, safe='')}/{urllib.parse.quote(eff_scope_id, safe='')}/v{eff_ver}/{urllib.parse.quote(action, safe='')}?input={enc}\"")
  lines.push("            if len(get_url) <= 8192:")
  lines.push("                return self._send(\"GET\", get_url, None, headers)")
  lines.push("        headers[\"Content-Type\"] = \"application/json\"")
  lines.push("        opts: dict[str, Any] = {\"version\": eff_ver}")
  lines.push("        if idempotency_key is not None:")
  lines.push("            opts[\"idempotency_key\"] = idempotency_key")
  lines.push("        body = json.dumps({\"action\": action, \"scope\": eff_scope, \"scope_id\": eff_scope_id, \"input\": payload, \"options\": opts}).encode(\"utf-8\")")
  lines.push("        return self._send(\"POST\", f\"{self._origin}/api/v1/invoke\", body, headers)")
  lines.push("")
  lines.push("    def _send(self, method: str, url: str, body: bytes | None, headers: dict[str, str]) -> dict[str, Any]:")
  lines.push("        req = urllib.request.Request(url, data=body, headers=headers, method=method)")
  lines.push("        try:")
  lines.push("            with urllib.request.urlopen(req, timeout=self._timeout) as resp:")
  lines.push("                return json.loads(resp.read().decode(\"utf-8\"))")
  lines.push("        except urllib.error.HTTPError as exc:")
  lines.push("            raw = exc.read().decode(\"utf-8\", errors=\"replace\")")
  lines.push("            try:")
  lines.push("                parsed = json.loads(raw)")
  lines.push("                err = parsed.get(\"error\", {})")
  lines.push("                raise WorkspaceActionError(exc.code, str(err.get(\"code\", \"invoke_failed\")), str(err.get(\"message\", raw)), err.get(\"details\", {})) from None")
  lines.push("            except json.JSONDecodeError:")
  lines.push("                raise WorkspaceActionError(exc.code, \"invoke_failed\", raw) from None")
  lines.push("")
  return lines.join("\n")
}

export const extractGeneratedSdkDigestHeader = (content: string): string | null => {
  const m = /(?:\/\/|#)\s*@openagents-catalog-sha256:\s*([0-9a-f]{64})/i.exec(content)
  return m ? m[1]!.toLowerCase() : null
}
