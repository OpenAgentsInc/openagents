// Firm reason: 6 (Approved packages/shared zero-dep TypeScript leaf module for Antigravity ACP protocol normalization, config discovery cache, diff synthesis, and question/elicitation helpers #14344).

export type AntigravityThoughtLevel = "low" | "medium" | "high" | "xhigh" | "max"

export const ANTIGRAVITY_THOUGHT_LEVEL_ORDER: ReadonlyArray<AntigravityThoughtLevel> = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max"
]

const AGY_CREATED_AT_HEADER_RE = /^Created At: [^\r\n]*\r?\nCompleted At: [^\r\n]*\r?\n/
const AGY_EXIT_ZERO_HEADER_RE = /^Command exited with code 0\.\r?\n\r?\nCommand output:\r?\n/
const AGY_RUN_MCP_PREFIX_RE = /^run\s+mcp_([a-zA-Z0-9-]+)_(.+)$/i

const asObj = (val: unknown): Record<string, unknown> | null =>
  typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null

const asStr = (val: unknown): string => (typeof val === "string" ? val : "")

/**
 * Strips Antigravity ACP's diagnostic execution headers from shell & tool outputs:
 *  - `Created At: ...\nCompleted At: ...\n`
 *  - `Command exited with code 0.\n\nCommand output:\n`
 */
export const stripAntigravityToolOutputNoise = (raw: string): string => {
  if (!raw) return ""
  let cleaned = raw.replace(AGY_CREATED_AT_HEADER_RE, "")
  cleaned = cleaned.replace(AGY_EXIT_ZERO_HEADER_RE, "")
  return cleaned
}

/**
 * Strips Antigravity ACP's `"run mcp_<server>_<tool>"` prefix so MCP tool cards
 * display clean tool names (`<server>/<tool>` or `<tool>`).
 */
export const normalizeAntigravityToolTitle = (
  rawTitle: string
): {
  readonly title: string
  readonly mcpServer?: string | undefined
  readonly mcpTool?: string | undefined
} => {
  const trimmed = rawTitle.trim()
  const match = AGY_RUN_MCP_PREFIX_RE.exec(trimmed)
  if (!match) {
    return { title: trimmed }
  }
  const mcpServer = match[1]!.trim()
  const mcpTool = match[2]!.trim()
  return {
    title: mcpTool,
    mcpServer,
    mcpTool
  }
}

export interface NormalizedAntigravityToolInvocation {
  readonly toolName: string
  readonly title: string
  readonly input: Readonly<Record<string, unknown>>
  readonly isSubagentTask: boolean
  readonly mcpServer?: string | undefined
}

/**
 * Normalizes Antigravity ACP `tool_call` metadata:
 *  1. Unwraps `"run mcp_<server>_<tool>"` prefixes.
 *  2. Normalizes `invoke_subagent` (`{ Prompt, Role, TypeName }`) into canonical
 *     `Task` (`{ prompt, description, subagent_type }`).
 */
export const normalizeAntigravityToolInvocation = (params: {
  readonly rawName?: string | undefined
  readonly rawTitle?: string | undefined
  readonly rawKind?: string | undefined
  readonly rawInput?: unknown
}): NormalizedAntigravityToolInvocation => {
  const inputRec = asObj(params.rawInput) ?? {}
  const rawName = (params.rawName ?? "").trim()
  const unwrapped = normalizeAntigravityToolTitle(params.rawTitle ?? rawName)
  const candidateName = (rawName || unwrapped.title).trim()

  const isInvokeSubagent =
    candidateName === "invoke_subagent" ||
    unwrapped.title === "invoke_subagent" ||
    (typeof inputRec["Prompt"] === "string" &&
      (typeof inputRec["Role"] === "string" || typeof inputRec["TypeName"] === "string"))

  if (isInvokeSubagent) {
    const prompt = asStr(inputRec["Prompt"] ?? inputRec["prompt"]).trim()
    const description = asStr(inputRec["Role"] ?? inputRec["description"]).trim() || "Subagent task"
    const subagentType = asStr(inputRec["TypeName"] ?? inputRec["subagent_type"]).trim() || "self"
    return {
      toolName: "Task",
      title: description,
      input: {
        ...inputRec,
        prompt,
        description,
        subagent_type: subagentType
      },
      isSubagentTask: true
    }
  }

  return {
    toolName: unwrapped.mcpTool ?? (candidateName || "Tool"),
    title: unwrapped.title || candidateName || "Tool",
    input: inputRec,
    isSubagentTask: false,
    ...(unwrapped.mcpServer ? { mcpServer: unwrapped.mcpServer } : {})
  }
}

/**
 * Computes a deterministic `launchFingerprint` over `[sortedEnv, sortedUnsetEnvKeys, command, args, dirs, mcp]`
 * so idle ACP sessions transparently close and reopen via `session/resume` whenever credentials,
 * binary version, workspace roots, or MCP endpoints change.
 */
export const computeAcpLaunchFingerprint = (input: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly additionalDirectories?: ReadonlyArray<string> | undefined
  readonly env: Readonly<Record<string, string | undefined>>
  readonly unsetEnvKeys?: ReadonlyArray<string> | undefined
  readonly mcpServers?: ReadonlyArray<{ readonly name: string; readonly url?: string | undefined; readonly command?: string | undefined }> | undefined
}): string => {
  const sortedEnv: Array<[string, string]> = []
  const derivedUnset: Set<string> = new Set(input.unsetEnvKeys ?? [])
  for (const [key, value] of Object.entries(input.env)) {
    if (value === undefined) {
      derivedUnset.add(key)
    } else {
      sortedEnv.push([key, value])
    }
  }
  sortedEnv.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const sortedUnset = [...derivedUnset].sort()
  const sortedDirs = [...(input.additionalDirectories ?? [])].map((d) => d.trim()).filter(Boolean).sort()
  const sortedMcp = [...(input.mcpServers ?? [])]
    .map((s) => `${s.name}:${s.url ?? s.command ?? ""}`)
    .sort()

  return JSON.stringify([
    sortedEnv,
    sortedUnset,
    input.command.trim(),
    [...input.args],
    input.cwd.trim(),
    sortedDirs,
    sortedMcp
  ])
}

export interface ParsedAcpModelOption {
  readonly id: string
  readonly label: string
  readonly description?: string | undefined
  readonly supportedEfforts: ReadonlyArray<AntigravityThoughtLevel>
  readonly defaultEffort?: AntigravityThoughtLevel | undefined
}

export interface ParsedAntigravitySessionConfig {
  readonly models: ReadonlyArray<ParsedAcpModelOption>
  readonly currentModel: string | null
  readonly supportedEfforts: ReadonlyArray<AntigravityThoughtLevel>
  readonly currentEffort: AntigravityThoughtLevel | null
  readonly modes: ReadonlyArray<string>
  readonly currentMode: string | null
}

const isThoughtLevel = (value: string): value is AntigravityThoughtLevel =>
  (ANTIGRAVITY_THOUGHT_LEVEL_ORDER as ReadonlyArray<string>).includes(value)

const extractOptionChoices = (
  rawOptions: unknown
): Array<{
  readonly value: string
  readonly label: string
  readonly description?: string | undefined
  readonly meta: Record<string, unknown> | null
}> => {
  if (!Array.isArray(rawOptions)) return []
  const out: Array<{
    readonly value: string
    readonly label: string
    readonly description?: string | undefined
    readonly meta: Record<string, unknown> | null
  }> = []
  for (const item of rawOptions) {
    const rec = asObj(item)
    if (!rec) continue
    // Support grouped options (`{ group, options: [...] }`) as well as flat options
    if (Array.isArray(rec["options"])) {
      out.push(...extractOptionChoices(rec["options"]))
      continue
    }
    const value = asStr(rec["value"] ?? rec["id"]).trim()
    if (!value) continue
    const label = asStr(rec["name"] ?? rec["label"]).trim() || value
    const description = asStr(rec["description"]).trim() || undefined
    out.push({
      value,
      label,
      ...(description ? { description } : {}),
      meta: asObj(rec["_meta"])
    })
  }
  return out
}

/**
 * Extracts dynamic `model`, `thought_level` (`low`..`max`), and execution `modes`
 * (`default`, `accept-edits`, `auto`, `plan`) from ACP `configOptions` & `modes`.
 */
export const parseAntigravityConfigOptions = (
  configOptions: ReadonlyArray<unknown> | undefined,
  modesRaw?: unknown
): ParsedAntigravitySessionConfig => {
  let currentModel: string | null = null
  let currentEffort: AntigravityThoughtLevel | null = null
  let currentMode: string | null = null
  const supportedEfforts: Array<AntigravityThoughtLevel> = []
  const modes: Array<string> = []
  const rawModels: Array<{
    readonly id: string
    readonly label: string
    readonly description?: string | undefined
    readonly explicitEfforts?: ReadonlyArray<AntigravityThoughtLevel> | undefined
    readonly defaultEffort?: AntigravityThoughtLevel | undefined
  }> = []

  for (const rawOpt of configOptions ?? []) {
    const opt = asObj(rawOpt)
    if (!opt) continue
    const id = asStr(opt["id"] ?? opt["configId"]).trim()
    const category = asStr(opt["category"]).trim()
    const choices = extractOptionChoices(opt["options"])
    const curVal = asStr(opt["currentValue"]).trim()

    if (id === "model" || category === "model") {
      if (curVal) currentModel = curVal
      for (const ch of choices) {
        const agyMeta = asObj(ch.meta?.["antigravity"]) ?? ch.meta
        const rawSupported = Array.isArray(agyMeta?.["supportedThoughtLevels"])
          ? agyMeta["supportedThoughtLevels"]
          : Array.isArray(agyMeta?.["thoughtLevels"])
            ? agyMeta["thoughtLevels"]
            : null
        const explicitEfforts = rawSupported
          ? rawSupported
              .map((x) => asStr(x).trim().toLowerCase())
              .filter(isThoughtLevel)
          : undefined
        const defEff = asStr(agyMeta?.["defaultThoughtLevel"]).trim().toLowerCase()
        rawModels.push({
          id: ch.value,
          label: ch.label,
          ...(ch.description ? { description: ch.description } : {}),
          ...(explicitEfforts !== undefined ? { explicitEfforts } : {}),
          ...(isThoughtLevel(defEff) ? { defaultEffort: defEff } : {})
        })
      }
    } else if (
      id === "thought_level" ||
      id === "reasoning_effort" ||
      category === "thought_level"
    ) {
      if (isThoughtLevel(curVal.toLowerCase())) {
        currentEffort = curVal.toLowerCase() as AntigravityThoughtLevel
      }
      for (const ch of choices) {
        const lower = ch.value.toLowerCase()
        if (isThoughtLevel(lower) && !supportedEfforts.includes(lower)) {
          supportedEfforts.push(lower)
        }
      }
    } else if (id === "mode" || category === "mode") {
      if (curVal) currentMode = curVal
      for (const ch of choices) {
        if (!modes.includes(ch.value)) modes.push(ch.value)
      }
    }
  }

  const modesObj = asObj(modesRaw)
  if (modesObj) {
    const curModeId = asStr(modesObj["currentModeId"]).trim()
    if (curModeId) currentMode = curModeId
    const avail = Array.isArray(modesObj["availableModes"]) ? modesObj["availableModes"] : []
    for (const m of avail) {
      const mRec = asObj(m)
      const modeId = asStr(mRec?.["id"] ?? mRec?.["modeId"]).trim()
      if (modeId && !modes.includes(modeId)) {
        modes.push(modeId)
      }
    }
  }

  const models: Array<ParsedAcpModelOption> = rawModels.map((m) => {
    // Models like Orchestrator explicitly omit effort support (`[]`) or advertise per-model levels
    const isOrchestrator = /\borchestrator\b/i.test(m.id) || /\borchestrator\b/i.test(m.label)
    const modelEfforts =
      m.explicitEfforts !== undefined
        ? m.explicitEfforts
        : isOrchestrator
          ? []
          : supportedEfforts
    return {
      id: m.id,
      label: m.label,
      ...(m.description ? { description: m.description } : {}),
      supportedEfforts: modelEfforts,
      ...(m.defaultEffort
        ? { defaultEffort: m.defaultEffort }
        : currentEffort && modelEfforts.includes(currentEffort)
          ? { defaultEffort: currentEffort }
          : {})
    }
  })

  return {
    models,
    currentModel,
    supportedEfforts,
    currentEffort,
    modes,
    currentMode
  }
}

/**
 * Clamps a requested `thought_level` to the levels supported by the active model.
 * Returns `null` when the model does not accept `thought_level` (e.g. `Orchestrator`),
 * ensuring invalid effort combinations are never sent over ACP.
 */
export const clampAntigravityThoughtLevel = (
  requested: string | null | undefined,
  supportedEfforts: ReadonlyArray<AntigravityThoughtLevel>
): AntigravityThoughtLevel | null => {
  if (!requested) return null
  const clean = requested.trim().toLowerCase()
  if (!isThoughtLevel(clean)) return null
  if (supportedEfforts.length === 0) return null
  if (supportedEfforts.includes(clean)) return clean
  const reqIdx = ANTIGRAVITY_THOUGHT_LEVEL_ORDER.indexOf(clean)
  // Pick closest lower supported level, or lowest supported level
  for (let i = reqIdx - 1; i >= 0; i -= 1) {
    const candidate = ANTIGRAVITY_THOUGHT_LEVEL_ORDER[i]!
    if (supportedEfforts.includes(candidate)) return candidate
  }
  return supportedEfforts[0] ?? null
}

/**
 * 60-second per-model `configOptions` discovery cache so switching models/tabs
 * never blocks on redundant probe round-trips while staying fresh across CLI updates.
 */
export class AntigravityConfigOptionsCache {
  private readonly ttlMs: number
  private readonly entries = new Map<
    string,
    { readonly parsed: ParsedAntigravitySessionConfig; readonly cachedAtMs: number }
  >()

  constructor(ttlMs = 60_000) {
    this.ttlMs = Math.max(1_000, ttlMs)
  }

  get(key: string, nowMs = Date.now()): ParsedAntigravitySessionConfig | null {
    const entry = this.entries.get(key)
    if (!entry) return null
    if (nowMs - entry.cachedAtMs > this.ttlMs) {
      this.entries.delete(key)
      return null
    }
    return entry.parsed
  }

  set(key: string, parsed: ParsedAntigravitySessionConfig, nowMs = Date.now()): void {
    this.entries.set(key, { parsed, cachedAtMs: nowMs })
  }

  clear(): void {
    this.entries.clear()
  }
}

/**
 * Maps OpenAgents `ProviderPermissionMode` / delegate mode onto Antigravity ACP `modeId`.
 */
export const mapPermissionModeToAntigravityMode = (
  mode: string | undefined
): "default" | "accept-edits" | "auto" | "plan" => {
  switch (mode) {
    case "acceptEdits":
    case "auto-accept-edits":
    case "accept-edits":
      return "accept-edits"
    case "plan":
      return "plan"
    case "auto":
    case "bypass":
      return "auto"
    default:
      return "default"
  }
}

/**
 * Detects `session/request_permission` payloads that represent a multi-choice user
 * question rather than a binary tool approval:
 *  - `toolCallId` starts with `"interaction_"` OR
 *  - `>= 2` allow-kind (`allow_once` / `allow_always`) options and `0` reject-kind options.
 */
export const isAntigravityPermissionQuestion = (
  toolCallId: string,
  options: ReadonlyArray<{ readonly optionId: string; readonly kind: string }>
): boolean => {
  if (toolCallId.startsWith("interaction_")) return true
  let allowCount = 0
  let rejectCount = 0
  for (const opt of options) {
    if (opt.kind === "allow_once" || opt.kind === "allow_always") {
      allowCount += 1
    } else if (opt.kind === "reject_once" || opt.kind === "reject_always") {
      rejectCount += 1
    }
  }
  return allowCount >= 2 && rejectCount === 0
}

/**
 * Extracts an optional `_meta.agy.security.warning` security warning string attached
 * to `session/request_permission` payloads.
 */
export const extractAntigravitySecurityWarning = (
  params: Readonly<Record<string, unknown>>
): string | null => {
  const checkMeta = (meta: Record<string, unknown> | null): string | null => {
    if (!meta) return null
    const agy = asObj(meta["agy"]) ?? asObj(meta["antigravity"])
    const sec = asObj(agy?.["security"])
    const warning = asStr(sec?.["warning"]).trim()
    return warning.length > 0 ? warning : null
  }
  const topWarning = checkMeta(asObj(params["_meta"]))
  if (topWarning) return topWarning
  const toolCall = asObj(params["toolCall"])
  return checkMeta(asObj(toolCall?.["_meta"]))
}

export interface ParsedElicitationQuestionField {
  readonly key: string
  readonly label: string
  readonly description?: string | undefined
  readonly options: ReadonlyArray<string>
  readonly required: boolean
}

export interface ParsedElicitationQuestionPrompt {
  readonly message: string
  readonly fields: ReadonlyArray<ParsedElicitationQuestionField>
  readonly flatOptions: ReadonlyArray<string>
}

/**
 * Converts an ACP `elicitation/create` JSON-Schema form payload into a structured
 * interactive question prompt (`AskUserQuestion` card) and reconstructs the schema-valid
 * `content` response from a selected option or free-text reply.
 */
export const parseElicitationCreateQuestion = (
  params: Readonly<Record<string, unknown>>
): ParsedElicitationQuestionPrompt => {
  const message =
    asStr(params["message"]).trim() ||
    asStr(params["title"]).trim() ||
    "Agent requested additional information"
  const schema =
    asObj(params["requestedSchema"]) ??
    asObj(params["schema"]) ??
    {}
  const props = asObj(schema["properties"]) ?? {}
  const requiredSet = new Set(
    Array.isArray(schema["required"])
      ? schema["required"].filter((x): x is string => typeof x === "string")
      : []
  )
  const fields: Array<ParsedElicitationQuestionField> = []
  const flatOptions: Array<string> = []

  for (const [key, rawDef] of Object.entries(props)) {
    const def = asObj(rawDef)
    if (!def) continue
    const label = asStr(def["title"]).trim() || key
    const description = asStr(def["description"]).trim() || undefined
    const opts: Array<string> = []
    if (Array.isArray(def["enum"])) {
      for (const v of def["enum"]) {
        const s = asStr(v).trim()
        if (s) opts.push(s)
      }
    } else if (Array.isArray(def["oneOf"])) {
      for (const item of def["oneOf"]) {
        const rec = asObj(item)
        const s = asStr(rec?.["const"] ?? rec?.["title"]).trim()
        if (s) opts.push(s)
      }
    } else if (def["type"] === "boolean") {
      opts.push("true", "false")
    }
    fields.push({
      key,
      label,
      ...(description ? { description } : {}),
      options: opts,
      required: requiredSet.has(key)
    })
  }

  if (fields.length === 1 && fields[0]!.options.length > 0) {
    flatOptions.push(...fields[0]!.options)
  }

  return {
    message,
    fields,
    flatOptions
  }
}

export const buildElicitationResponseFromAnswer = (
  parsed: ParsedElicitationQuestionPrompt,
  input: {
    readonly approved: boolean
    readonly selectedOption?: string | undefined
    readonly freeText?: string | undefined
    readonly answersByField?: Readonly<Record<string, unknown>> | undefined
  }
): Readonly<Record<string, unknown>> => {
  if (!input.approved) {
    return { action: "decline" }
  }
  if (input.answersByField && Object.keys(input.answersByField).length > 0) {
    return { action: "accept", content: input.answersByField }
  }
  const content: Record<string, unknown> = {}
  const primaryValue = (input.selectedOption ?? input.freeText ?? "").trim()
  if (parsed.fields.length === 0) {
    if (primaryValue) content["response"] = primaryValue
    return { action: "accept", content }
  }
  const first = parsed.fields[0]!
  if (primaryValue === "true" && first.options.includes("true") && first.options.includes("false")) {
    content[first.key] = true
  } else if (primaryValue === "false" && first.options.includes("true") && first.options.includes("false")) {
    content[first.key] = false
  } else {
    content[first.key] = primaryValue || (first.options[0] ?? "")
  }
  return { action: "accept", content }
}

export interface NormalizedAntigravityPlan {
  readonly signature: string
  readonly entries: ReadonlyArray<{
    readonly content: string
    readonly status: string
    readonly priority?: string | undefined
  }>
  readonly markdown?: string | undefined
  readonly filePath?: string | undefined
}

/**
 * Normalizes `plan` / `plan_update` payloads (`entries`, `markdown`, `file`) and
 * computes a canonical deduplication signature so identical consecutive plan updates
 * are suppressed.
 */
export const normalizeAntigravityPlanUpdate = (
  update: Readonly<Record<string, unknown>>
): NormalizedAntigravityPlan | null => {
  const su = asStr(update["sessionUpdate"])
  if (su !== "plan" && su !== "plan_update") return null

  const rawEntries = Array.isArray(update["entries"]) ? update["entries"] : []
  const entries: Array<{
    readonly content: string
    readonly status: string
    readonly priority?: string | undefined
  }> = []
  for (const item of rawEntries) {
    const rec = asObj(item)
    if (!rec) continue
    const content = asStr(rec["content"] ?? rec["title"] ?? rec["text"]).trim()
    if (!content) continue
    const status = asStr(rec["status"]).trim() || "pending"
    const priority = asStr(rec["priority"]).trim() || undefined
    entries.push({
      content,
      status,
      ...(priority ? { priority } : {})
    })
  }

  const markdown = asStr(update["markdown"] ?? update["planMarkdown"] ?? update["text"]).trim() || undefined
  const fileObj = asObj(update["file"])
  const filePath =
    asStr(fileObj?.["path"] ?? fileObj?.["uri"] ?? update["filePath"]).trim() || undefined

  if (entries.length === 0 && !markdown && !filePath) {
    return null
  }

  const signature = JSON.stringify({ entries, markdown: markdown ?? "", filePath: filePath ?? "" })
  return {
    signature,
    entries,
    ...(markdown ? { markdown } : {}),
    ...(filePath ? { filePath } : {})
  }
}

/**
 * Synthesizes a compact unified diff (`--- a/<path>`, `+++ b/<path>`) from cached
 * `fs/read_text_file` (`oldText`) and `fs/write_text_file` (`newText`) snapshots when
 * a tool omits an explicit `type: "diff"` content block.
 */
export const synthesizeUnifiedDiffFromSnapshots = (
  displayPath: string,
  oldText: string | null,
  newText: string,
  maxLines = 400
): string => {
  const cleanPath = displayPath.replace(/^\/+/, "") || "file"
  const oldLines = oldText === null ? [] : oldText.split(/\r?\n/)
  const newLines = newText.split(/\r?\n/)

  if (oldText !== null && oldText === newText) {
    return ""
  }

  let prefix = 0
  const minLen = Math.min(oldLines.length, newLines.length)
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix += 1
  }

  let oldEnd = oldLines.length
  let newEnd = newLines.length
  while (
    oldEnd > prefix &&
    newEnd > prefix &&
    oldLines[oldEnd - 1] === newLines[newEnd - 1]
  ) {
    oldEnd -= 1
    newEnd -= 1
  }

  const ctxBefore = Math.max(0, prefix - 3)
  const ctxAfterOld = Math.min(oldLines.length, oldEnd + 3)
  const ctxAfterNew = Math.min(newLines.length, newEnd + 3)

  const headerOld = oldText === null ? "/dev/null" : `a/${cleanPath}`
  const headerNew = `b/${cleanPath}`
  const oldStart = oldText === null ? 0 : ctxBefore + 1
  const oldCount = oldText === null ? 0 : ctxAfterOld - ctxBefore
  const newStart = ctxBefore + 1
  const newCount = ctxAfterNew - ctxBefore

  const out: Array<string> = [
    `--- ${headerOld}`,
    `+++ ${headerNew}`,
    `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`
  ]

  for (let i = ctxBefore; i < prefix && out.length < maxLines; i += 1) {
    out.push(` ${oldLines[i]!}`)
  }
  if (oldText !== null) {
    for (let i = prefix; i < oldEnd && out.length < maxLines; i += 1) {
      out.push(`-${oldLines[i]!}`)
    }
  }
  for (let i = prefix; i < newEnd && out.length < maxLines; i += 1) {
    out.push(`+${newLines[i]!}`)
  }
  const trailingCount = Math.min(ctxAfterOld - oldEnd, ctxAfterNew - newEnd)
  for (let i = 0; i < trailingCount && out.length < maxLines; i += 1) {
    out.push(` ${newLines[newEnd + i]!}`)
  }

  return out.join("\n")
}
