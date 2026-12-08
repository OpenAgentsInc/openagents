// Firm reason: 6 (Approved packages/shared TypeScript Effect v4 leaf module for Antigravity ACP protocol normalization, config discovery cache, diff synthesis, and question/elicitation helpers #14344).
import { Cache, Clock, Context, Duration, Effect, Layer, Option } from "effect"

export type AntigravityThoughtLevel = "low" | "medium" | "high" | "xhigh" | "max"

export const ANTIGRAVITY_THOUGHT_LEVEL_ORDER: ReadonlyArray<AntigravityThoughtLevel> = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max"
]

/**
 * Sentinel representing an empty string `""` in UI/config option pickers (#46727, #46733).
 * Literal `"_empty"`, `"_t3/empty"`, or `"_oa/empty"` option values are escaped via
 * `ACP_LITERAL_OPTION_PREFIX` so they never collide with empty-string sentinels.
 */
export const ACP_EMPTY_OPTION_SENTINEL = "_oa/empty" as const
export const ACP_LITERAL_OPTION_PREFIX = "_oa/literal:" as const

export const encodeAcpChoiceValue = (rawValue: string): string => {
  if (rawValue === "") return ACP_EMPTY_OPTION_SENTINEL
  if (
    rawValue === "_empty" ||
    rawValue === "_t3/empty" ||
    rawValue === ACP_EMPTY_OPTION_SENTINEL ||
    rawValue.startsWith(ACP_LITERAL_OPTION_PREFIX)
  ) {
    return `${ACP_LITERAL_OPTION_PREFIX}${rawValue}`
  }
  return rawValue
}

export const decodeAcpChoiceValue = (
  encodedValue: string,
  options?: { readonly hasLiteralUnderscoreEmpty?: boolean | undefined }
): string => {
  if (encodedValue === ACP_EMPTY_OPTION_SENTINEL || encodedValue === "_t3/empty") {
    return ""
  }
  if (encodedValue.startsWith(ACP_LITERAL_OPTION_PREFIX)) {
    return encodedValue.slice(ACP_LITERAL_OPTION_PREFIX.length)
  }
  if (encodedValue === "_empty") {
    return options?.hasLiteralUnderscoreEmpty ? "_empty" : ""
  }
  return encodedValue
}

/**
 * Normalizes `"Default"` (case-insensitive) model picker sentinels to `undefined`
 * so literal `"Default"` is never sent to `session/set_model` or `session/set_config_option` (#48754).
 */
export const isDefaultAcpModelSentinel = (model: string | null | undefined): boolean => {
  if (typeof model !== "string") return true
  const trimmed = model.trim()
  return trimmed.length === 0 || trimmed.toLowerCase() === "default"
}

export const normalizeAcpModelSelection = (
  model: string | null | undefined
): string | undefined => {
  if (typeof model !== "string") return undefined
  const trimmed = model.trim()
  if (trimmed.length === 0 || trimmed.toLowerCase() === "default") {
    return undefined
  }
  return trimmed
}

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
  readonly isUpdateSteps?: boolean | undefined
  readonly mcpServer?: string | undefined
}

const AGY_RUN_BUILTIN_PREFIX_RE = /^(?:run|running)\s+([a-zA-Z0-9_-]+)$/i

const unwrapBuiltinRunTitle = (title: string): string => {
  const m = AGY_RUN_BUILTIN_PREFIX_RE.exec(title.trim())
  return m ? m[1]!.trim() : title.trim()
}

export const isAntigravityUpdateStepsTool = (params: {
  readonly rawName?: string | undefined
  readonly rawTitle?: string | undefined
  readonly rawInput?: unknown
}): boolean => {
  const rawName = unwrapBuiltinRunTitle(params.rawName ?? "")
  const rawTitle = unwrapBuiltinRunTitle(params.rawTitle ?? "")
  if (rawName === "update_steps" || rawTitle === "update_steps") {
    return true
  }
  return false
}

/**
 * Normalizes Antigravity ACP `tool_call` metadata:
 *  1. Unwraps `"run mcp_<server>_<tool>"` prefixes.
 *  2. Normalizes `invoke_subagent` (`{ Prompt, Role, TypeName }`) and `swarm` (`{ action: "add" }`)
 *     into canonical `Task` (`{ prompt, description, subagent_type }`, `#42649`, `#46929`).
 *  3. Recognizes `update_steps` checklist updates (`#41923`).
 */
export const normalizeAntigravityToolInvocation = (params: {
  readonly rawName?: string | undefined
  readonly rawTitle?: string | undefined
  readonly rawKind?: string | undefined
  readonly rawInput?: unknown
  readonly rawMeta?: unknown
}): NormalizedAntigravityToolInvocation => {
  const inputRec = asObj(params.rawInput) ?? {}
  const rawName = (params.rawName ?? "").trim()
  const unwrapped = normalizeAntigravityToolTitle(params.rawTitle ?? rawName)
  const builtinTitle = !unwrapped.mcpServer ? unwrapBuiltinRunTitle(unwrapped.title) : unwrapped.title
  const candidateName = (rawName || builtinTitle || unwrapped.title).trim()
  const metaObj = asObj(params.rawMeta)
  const agyMeta = asObj(metaObj?.["antigravity"]) ?? asObj(metaObj?.["agy"])
  const swarmMeta = asObj(agyMeta?.["swarm"])

  if (
    !unwrapped.mcpServer &&
    (candidateName === "update_steps" || builtinTitle === "update_steps")
  ) {
    return {
      toolName: "update_steps",
      title: "Update steps",
      input: inputRec,
      isSubagentTask: false,
      isUpdateSteps: true
    }
  }

  const isInvokeSubagent =
    !unwrapped.mcpServer &&
    (candidateName === "invoke_subagent" ||
      builtinTitle === "invoke_subagent" ||
      (typeof inputRec["Prompt"] === "string" &&
        (typeof inputRec["Role"] === "string" || typeof inputRec["TypeName"] === "string")))

  if (isInvokeSubagent) {
    const prompt = asStr(inputRec["Prompt"] ?? inputRec["prompt"]).trim()
    const description = asStr(inputRec["Role"] ?? inputRec["description"]).trim() || "Subagent task"
    const subagentType = asStr(inputRec["TypeName"] ?? inputRec["subagent_type"]).trim() || "self"
    const model = normalizeAcpModelSelection(asStr(inputRec["Model"] ?? inputRec["model"]))
    return {
      toolName: "Task",
      title: description,
      input: {
        ...inputRec,
        prompt,
        description,
        subagent_type: subagentType,
        ...(model ? { model } : {})
      },
      isSubagentTask: true
    }
  }

  const swarmToolName = asStr(swarmMeta?.["tool"]).trim()
  const isSwarmTool =
    !unwrapped.mcpServer &&
    (candidateName === "swarm" ||
      builtinTitle === "swarm" ||
      swarmToolName === "swarm")

  if (isSwarmTool) {
    const action = asStr(inputRec["action"]).trim().toLowerCase()
    if (action === "add") {
      const rosterName = asStr(inputRec["name"]).trim()
      const tasks = Array.isArray(inputRec["tasks"]) ? inputRec["tasks"] : undefined
      const copyCount = typeof inputRec["n"] === "number" && Number.isFinite(inputRec["n"]) ? Math.max(1, Math.floor(inputRec["n"])) : 1
      const workerCount = tasks && tasks.length > 0 ? tasks.length : copyCount
      const brief = asStr(inputRec["brief"] ?? inputRec["prompt"]).trim()
      const model = normalizeAcpModelSelection(asStr(inputRec["model"]))
      const description =
        workerCount > 1 && rosterName
          ? `Swarm @${rosterName}-1..${workerCount}`
          : rosterName
            ? `Swarm @${rosterName}`
            : workerCount > 1
              ? `Swarm (${workerCount} workers)`
              : "Swarm worker"
      return {
        toolName: "Task",
        title: description,
        input: {
          ...inputRec,
          prompt: brief,
          description,
          subagent_type: "swarm",
          worker_count: workerCount,
          ...(rosterName ? { swarm_name: rosterName } : {}),
          ...(model ? { model } : {})
        },
        isSubagentTask: true
      }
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
  readonly id: string
  readonly value: string
  readonly label: string
  readonly description?: string | undefined
  readonly meta: Record<string, unknown> | null
}> => {
  if (!Array.isArray(rawOptions)) return []
  const out: Array<{
    readonly id: string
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
    const hasExplicitStringValue = typeof rec["value"] === "string" || typeof rec["id"] === "string"
    if (!hasExplicitStringValue) continue
    const rawValue = typeof rec["value"] === "string" ? rec["value"] : (rec["id"] as string)
    const trimmedValue = rawValue.trim()
    const rawLabel = asStr(rec["name"] ?? rec["label"]).trim()
    if (!trimmedValue && rawValue !== "" && !rawLabel) continue
    const value = rawValue === "" ? "" : trimmedValue
    const id = encodeAcpChoiceValue(value)
    const label = rawLabel || (value === "" ? "(Default)" : value)
    const description = asStr(rec["description"]).trim() || undefined
    out.push({
      id,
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
      const normalizedCurrent = normalizeAcpModelSelection(curVal)
      if (normalizedCurrent) currentModel = normalizedCurrent
      for (const ch of choices) {
        if (!ch.value || isDefaultAcpModelSentinel(ch.value)) continue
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

  /** Effectful TTL lookup honoring Effect `Clock` / `TestClock` (#14519). */
  readonly getEffect = Effect.fn("AntigravityConfigOptionsCache.get")(function*(
    this: AntigravityConfigOptionsCache,
    key: string
  ) {
    const nowMs = yield* Clock.currentTimeMillis
    return this.get(key, nowMs)
  })

  /** Effectful TTL write honoring Effect `Clock` / `TestClock` (#14519). */
  readonly setEffect = Effect.fn("AntigravityConfigOptionsCache.set")(function*(
    this: AntigravityConfigOptionsCache,
    key: string,
    parsed: ParsedAntigravitySessionConfig
  ) {
    const nowMs = yield* Clock.currentTimeMillis
    this.set(key, parsed, nowMs)
  })

  readonly clearEffect: Effect.Effect<void> = Effect.sync(() => {
    this.clear()
  })
}

export interface AntigravityConfigOptionsCacheApi {
  readonly get: (key: string) => Effect.Effect<Option.Option<ParsedAntigravitySessionConfig>>
  readonly set: (key: string, parsed: ParsedAntigravitySessionConfig) => Effect.Effect<void>
  readonly clear: Effect.Effect<void>
}

export class AntigravityConfigOptionsCacheService extends Context.Service<
  AntigravityConfigOptionsCacheService,
  AntigravityConfigOptionsCacheApi
>()("@openagentsinc/shared/AntigravityConfigOptionsCacheService") {}

/**
 * Effect `Cache.make`-backed config options cache honoring Effect `Clock` / `TestClock` (#14519).
 */
export const makeAntigravityConfigOptionsCacheLayer = (opts?: {
  readonly ttlMs?: number | undefined
  readonly capacity?: number | undefined
}): Layer.Layer<AntigravityConfigOptionsCacheService> =>
  Layer.effect(
    AntigravityConfigOptionsCacheService,
    Effect.gen(function*() {
      const ttlMs = Math.max(1_000, opts?.ttlMs ?? 60_000)
      const capacity = Math.max(16, opts?.capacity ?? 256)
      const cache = yield* Cache.make<string, Option.Option<ParsedAntigravitySessionConfig>>({
        capacity,
        timeToLive: Duration.millis(ttlMs),
        lookup: () => Effect.succeed(Option.none<ParsedAntigravitySessionConfig>())
      })
      return {
        get: (key) =>
          Effect.map(Cache.getOption(cache, key), (outer) =>
            Option.isSome(outer) ? outer.value : Option.none<ParsedAntigravitySessionConfig>()
          ),
        set: (key, parsed) => Cache.set(cache, key, Option.some(parsed)),
        clear: Cache.invalidateAll(cache)
      }
    })
  )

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

export type ElicitationQuestionFieldKind =
  | "choice"
  | "multi_select"
  | "boolean"
  | "integer"
  | "number"
  | "text"

export interface ParsedElicitationChoiceOption {
  readonly id: string
  readonly value: string
  readonly label: string
  readonly description?: string | undefined
}

export interface ParsedElicitationQuestionField {
  readonly key: string
  readonly label: string
  readonly description?: string | undefined
  readonly options: ReadonlyArray<string>
  readonly required: boolean
  readonly kind?: ElicitationQuestionFieldKind | undefined
  readonly multiSelect?: boolean | undefined
  readonly minItems?: number | undefined
  readonly maxItems?: number | undefined
  readonly minLength?: number | undefined
  readonly allowsEmpty?: boolean | undefined
  readonly companionKey?: string | undefined
  readonly allowCustomAnswer?: boolean | undefined
  readonly hasLiteralUnderscoreEmpty?: boolean | undefined
  readonly optionChoices?: ReadonlyArray<ParsedElicitationChoiceOption> | undefined
}

export interface ParsedElicitationQuestionPrompt {
  readonly message: string
  readonly fields: ReadonlyArray<ParsedElicitationQuestionField>
  readonly flatOptions: ReadonlyArray<string>
}

const disambiguateElicitationChoiceOptions = (
  rawItems: ReadonlyArray<{
    readonly value: string
    readonly title?: string | undefined
    readonly description?: string | undefined
  }>
): ReadonlyArray<ParsedElicitationChoiceOption> => {
  const prelim = rawItems.map((item) => {
    const baseLabel =
      (item.title ?? "").trim() ||
      (item.value.trim() !== "" ? item.value.trim() : JSON.stringify(item.value))
    return {
      id: encodeAcpChoiceValue(item.value),
      value: item.value,
      baseLabel,
      description: (item.description ?? "").trim() || undefined
    }
  })
  const counts = new Map<string, number>()
  for (const item of prelim) {
    counts.set(item.baseLabel, (counts.get(item.baseLabel) ?? 0) + 1)
  }
  const firstPass = prelim.map((item) => {
    if ((counts.get(item.baseLabel) ?? 0) <= 1) {
      return {
        id: item.id,
        value: item.value,
        label: item.baseLabel,
        ...(item.description ? { description: item.description } : {})
      }
    }
    const suffix = item.value === "" ? ACP_EMPTY_OPTION_SENTINEL : item.value
    return {
      id: item.id,
      value: item.value,
      label: `${item.baseLabel} [${suffix}]`,
      ...(item.description ? { description: item.description } : {})
    }
  })
  // Guard against a literal label colliding with a disambiguated `Label [val]` label
  const secondCounts = new Map<string, number>()
  for (const item of firstPass) {
    secondCounts.set(item.label, (secondCounts.get(item.label) ?? 0) + 1)
  }
  if ([...secondCounts.values()].every((c) => c === 1)) {
    return firstPass
  }
  return prelim.map((item) => ({
    id: item.id,
    value: item.value,
    label: `${item.baseLabel} [${item.id}]`,
    ...(item.description ? { description: item.description } : {})
  }))
}

const extractSchemaChoiceItems = (
  def: Record<string, unknown>
): ReadonlyArray<ParsedElicitationChoiceOption> | null => {
  if (Array.isArray(def["oneOf"]) || Array.isArray(def["anyOf"])) {
    const entries = (Array.isArray(def["oneOf"]) ? def["oneOf"] : def["anyOf"]) as ReadonlyArray<unknown>
    const items: Array<{ value: string; title?: string; description?: string }> = []
    for (const item of entries) {
      const rec = asObj(item)
      if (!rec || typeof rec["const"] !== "string") continue
      items.push({
        value: rec["const"],
        ...(typeof rec["title"] === "string" ? { title: rec["title"] } : {}),
        ...(typeof rec["description"] === "string" ? { description: rec["description"] } : {})
      })
    }
    return items.length > 0 ? disambiguateElicitationChoiceOptions(items) : null
  }
  if (Array.isArray(def["enum"])) {
    const items: Array<{ value: string }> = []
    for (const v of def["enum"]) {
      if (typeof v !== "string") continue
      items.push({ value: v })
    }
    return items.length > 0 ? disambiguateElicitationChoiceOptions(items) : null
  }
  return null
}

/**
 * Converts an ACP `elicitation/create` JSON-Schema form payload into a structured
 * interactive question prompt (`AskUserQuestion` card) and reconstructs the schema-valid
 * `content` response from selected options or free-text replies.
 *
 * Includes Wave T3-N1 fixes:
 *  - Fold `<id>_other` / `<id>__other` free-text companion properties (#43233)
 *  - Omit skipped optional boolean, choice, number, integer, and `minLength >= 1` text (#43380, #43251, #46667)
 *  - Distinguish literal `""` from `_empty` / `_t3/empty` / `_oa/empty` sentinels (#46727, #46733)
 *  - Parse & validate `minItems` / `maxItems` on multi-select fields (#48334)
 *  - Disambiguate duplicate choice titles with `[<value>]` (#48427)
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

  interface RawParsedField {
    readonly key: string
    readonly label: string
    readonly description?: string | undefined
    readonly kind: ElicitationQuestionFieldKind
    readonly required: boolean
    readonly optionChoices: ReadonlyArray<ParsedElicitationChoiceOption>
    readonly minItems?: number | undefined
    readonly maxItems?: number | undefined
    readonly minLength?: number | undefined
    readonly allowsEmpty?: boolean | undefined
    readonly hasLiteralUnderscoreEmpty: boolean
  }

  const rawFieldsByKey = new Map<string, RawParsedField>()
  const orderedKeys: Array<string> = []

  for (const [key, rawDef] of Object.entries(props)) {
    const def = asObj(rawDef)
    if (!def || key.trim() !== key || key.length === 0) continue
    const label = asStr(def["title"]).trim() || key
    const description = asStr(def["description"]).trim() || undefined
    const propType = asStr(def["type"]).trim()

    let kind: ElicitationQuestionFieldKind = "text"
    let optionChoices: ReadonlyArray<ParsedElicitationChoiceOption> = []
    let minItems: number | undefined
    let maxItems: number | undefined
    let minLength: number | undefined
    let allowsEmpty: boolean | undefined

    if (propType === "array") {
      const itemsDef = asObj(def["items"])
      const arrayChoices = itemsDef ? extractSchemaChoiceItems(itemsDef) : null
      if (!arrayChoices || arrayChoices.length === 0) continue
      const min =
        typeof def["minItems"] === "number" && Number.isFinite(def["minItems"]) && def["minItems"] >= 0
          ? Math.floor(def["minItems"])
          : undefined
      const max =
        typeof def["maxItems"] === "number" && Number.isFinite(def["maxItems"]) && def["maxItems"] >= 0
          ? Math.floor(def["maxItems"])
          : undefined
      if (max === 0 || (min !== undefined && max !== undefined && min > max) || (min !== undefined && min > arrayChoices.length)) {
        continue
      }
      kind = "multi_select"
      optionChoices = arrayChoices
      minItems = min
      maxItems = max
    } else if (propType === "boolean") {
      kind = "boolean"
      optionChoices = [
        { id: "true", value: "true", label: "true", description: "Yes" },
        { id: "false", value: "false", label: "false", description: "No" }
      ]
    } else if (propType === "integer") {
      kind = "integer"
    } else if (propType === "number") {
      kind = "number"
    } else {
      const stringChoices = extractSchemaChoiceItems(def)
      if (stringChoices && stringChoices.length > 0) {
        kind = "choice"
        optionChoices = stringChoices
      } else {
        kind = "text"
        if (typeof def["minLength"] === "number" && Number.isFinite(def["minLength"]) && def["minLength"] >= 0) {
          minLength = Math.floor(def["minLength"])
        }
        allowsEmpty = !(minLength !== undefined && minLength >= 1)
      }
    }

    const hasLiteralUnderscoreEmpty = optionChoices.some((c) => c.value === "_empty")
    orderedKeys.push(key)
    rawFieldsByKey.set(key, {
      key,
      label,
      ...(description ? { description } : {}),
      kind,
      required: requiredSet.has(key),
      optionChoices,
      ...(minItems !== undefined ? { minItems } : {}),
      ...(maxItems !== undefined ? { maxItems } : {}),
      ...(minLength !== undefined ? { minLength } : {}),
      ...(allowsEmpty !== undefined ? { allowsEmpty } : {}),
      hasLiteralUnderscoreEmpty
    })
  }

  // Fold optional `<id>__other` or `<id>_other` free-text companion fields into parent choice (#43233)
  const companionByParent = new Map<string, string>()
  const foldedCompanionKeys = new Set<string>()
  for (const key of orderedKeys) {
    const parent = rawFieldsByKey.get(key)
    if (!parent || (parent.kind !== "choice" && parent.kind !== "multi_select")) continue
    const hasExplicitOtherOption = parent.optionChoices.some(
      (c) => c.value.trim().toLowerCase() === "other" || c.label.trim().toLowerCase() === "other"
    )
    // Optional single-choice folds `<id>_other`; required choice/multi-select folds when `"Other"` is an option (e.g. Antigravity ask_question `q1` + `q1_other`)
    if (parent.kind === "multi_select" && !hasExplicitOtherOption) continue
    if (parent.required && !hasExplicitOtherOption) continue

    const candidates = [`${key}__other`, `${key}_other`]
    const matchedCompanion = candidates.find((cand) => {
      const comp = rawFieldsByKey.get(cand)
      return comp !== undefined && comp.kind === "text" && !comp.required && !foldedCompanionKeys.has(cand)
    })
    if (matchedCompanion !== undefined) {
      companionByParent.set(key, matchedCompanion)
      foldedCompanionKeys.add(matchedCompanion)
    }
  }

  let visibleKeys = orderedKeys.filter((k) => !foldedCompanionKeys.has(k))
  if (visibleKeys.length > 1 && visibleKeys.every((k) => /^q\d+$/.test(k))) {
    visibleKeys = [...visibleKeys].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
  }

  const fields: Array<ParsedElicitationQuestionField> = visibleKeys.map((key) => {
    const raw = rawFieldsByKey.get(key)!
    const companionKey = companionByParent.get(key)
    return {
      key: raw.key,
      label: raw.label,
      ...(raw.description ? { description: raw.description } : {}),
      options: raw.optionChoices.map((c) => c.label),
      required: raw.required,
      kind: raw.kind,
      ...(raw.kind === "multi_select" ? { multiSelect: true } : {}),
      ...(raw.minItems !== undefined ? { minItems: raw.minItems } : {}),
      ...(raw.maxItems !== undefined ? { maxItems: raw.maxItems } : {}),
      ...(raw.minLength !== undefined ? { minLength: raw.minLength } : {}),
      ...(raw.allowsEmpty !== undefined ? { allowsEmpty: raw.allowsEmpty } : {}),
      ...(companionKey ? { companionKey, allowCustomAnswer: true } : {}),
      ...(raw.hasLiteralUnderscoreEmpty ? { hasLiteralUnderscoreEmpty: true } : {}),
      ...(raw.optionChoices.length > 0 ? { optionChoices: raw.optionChoices } : {})
    }
  })

  const flatOptions: Array<string> = []
  if (fields.length === 1 && fields[0]!.options.length > 0) {
    flatOptions.push(...fields[0]!.options)
  }

  return {
    message,
    fields,
    flatOptions
  }
}

const matchChoiceSelection = (
  rawSelection: string,
  choices: ReadonlyArray<ParsedElicitationChoiceOption>,
  hasLiteralUnderscoreEmpty: boolean
): ParsedElicitationChoiceOption | undefined => {
  // 1. Exact encoded choice id match (`_oa/empty`, `_oa/literal:_empty`, etc.)
  const byId = choices.find((c) => c.id === rawSelection)
  if (byId) return byId
  // 2. Exact display label match (including disambiguated `Title [value]` #48427)
  const byLabel = choices.find((c) => c.label === rawSelection)
  if (byLabel) return byLabel
  // 3. Decoded raw option value match (`_t3/empty` -> `""`, `_empty` -> `""` unless literal `_empty` exists)
  const decoded = decodeAcpChoiceValue(rawSelection, { hasLiteralUnderscoreEmpty })
  return choices.find((c) => c.value === decoded)
}

export const buildElicitationResponseFromAnswer = (
  parsed: ParsedElicitationQuestionPrompt,
  input: {
    readonly approved: boolean
    readonly selectedOption?: string | undefined
    readonly selectedOptions?: ReadonlyArray<string> | undefined
    readonly freeText?: string | undefined
    readonly answersByField?: Readonly<Record<string, unknown>> | undefined
  }
): Readonly<Record<string, unknown>> => {
  if (!input.approved) {
    return { action: "decline" }
  }

  const hasExplicitFieldMap = input.answersByField !== undefined
  const rawByField: Record<string, unknown> = hasExplicitFieldMap ? { ...input.answersByField } : {}

  if (!hasExplicitFieldMap && parsed.fields.length === 0) {
    const primaryValue = (input.selectedOption ?? input.freeText ?? "").trim()
    const entries: Array<[string, unknown]> = primaryValue ? [["response", primaryValue]] : []
    return { action: "accept", content: Object.fromEntries(entries) }
  }

  if (!hasExplicitFieldMap && parsed.fields.length > 0) {
    const first = parsed.fields[0]!
    if (first.kind === "multi_select") {
      if (input.selectedOptions !== undefined) {
        rawByField[first.key] = input.selectedOptions
      } else if (input.selectedOption !== undefined) {
        rawByField[first.key] = input.selectedOption === "" ? [] : [input.selectedOption]
      } else if (input.freeText !== undefined) {
        rawByField[first.key] = input.freeText === "" ? [] : [input.freeText]
      }
    } else if (input.selectedOption !== undefined) {
      rawByField[first.key] = input.selectedOption
      if (first.companionKey && input.freeText !== undefined && input.freeText.trim() !== "") {
        rawByField[first.companionKey] = input.freeText
      }
    } else if (input.freeText !== undefined) {
      rawByField[first.key] = input.freeText
    }
  }

  const entries: Array<[string, unknown]> = []
  const handledKeys = new Set<string>()

  for (const field of parsed.fields) {
    handledKeys.add(field.key)
    if (field.companionKey) handledKeys.add(field.companionKey)

    const kind = field.kind ?? (field.options.length > 0 ? "choice" : "text")
    const hasOwn = Object.prototype.hasOwnProperty.call(rawByField, field.key)
    const rawVal = hasOwn ? rawByField[field.key] : undefined
    const explicitCompanionRaw =
      field.companionKey && Object.prototype.hasOwnProperty.call(rawByField, field.companionKey)
        ? rawByField[field.companionKey]
        : undefined
    const explicitCompanionText =
      typeof explicitCompanionRaw === "string" && explicitCompanionRaw.trim() !== ""
        ? explicitCompanionRaw.trim()
        : undefined

    const choices: ReadonlyArray<ParsedElicitationChoiceOption> =
      field.optionChoices ??
      field.options.map((opt) => ({
        id: encodeAcpChoiceValue(opt),
        value: opt,
        label: opt
      }))
    const hasLiteralUnderscoreEmpty =
      field.hasLiteralUnderscoreEmpty ?? choices.some((c) => c.value === "_empty")
    const otherChoice = choices.find(
      (c) => c.value.trim().toLowerCase() === "other" || c.label.trim().toLowerCase() === "other"
    )

    if (kind === "boolean") {
      if (
        rawVal === undefined ||
        rawVal === null ||
        (typeof rawVal === "string" && rawVal.trim() === "")
      ) {
        if (field.required) return { action: "cancel" }
        continue
      }
      if (rawVal === true || rawVal === "true") {
        entries.push([field.key, true])
        continue
      }
      if (rawVal === false || rawVal === "false") {
        entries.push([field.key, false])
        continue
      }
      return { action: "cancel" }
    }

    if (kind === "integer" || kind === "number") {
      if (
        rawVal === undefined ||
        rawVal === null ||
        (typeof rawVal === "string" && rawVal.trim() === "")
      ) {
        if (field.required) return { action: "cancel" }
        continue
      }
      const parsedNum =
        typeof rawVal === "number"
          ? rawVal
          : typeof rawVal === "string"
            ? Number(rawVal.trim())
            : Number.NaN
      if (!Number.isFinite(parsedNum)) return { action: "cancel" }
      if (kind === "integer" && !Number.isInteger(parsedNum)) return { action: "cancel" }
      entries.push([field.key, parsedNum])
      continue
    }

    if (kind === "choice") {
      const hasEmptyStringChoice = choices.some((c) => c.value === "")
      if (
        rawVal === undefined ||
        rawVal === null ||
        (rawVal === "" && !hasEmptyStringChoice)
      ) {
        if (field.companionKey && explicitCompanionText) {
          if (otherChoice) {
            entries.push([field.key, otherChoice.value])
          } else if (field.required) {
            return { action: "cancel" }
          }
          entries.push([field.companionKey, explicitCompanionText])
          continue
        }
        // Preserve legacy fallback when approved without explicit answers on a required 1-field prompt
        if (!hasExplicitFieldMap && rawVal === undefined && field.required && choices.length > 0 && parsed.fields.length === 1 && input.selectedOption === undefined && input.freeText === undefined) {
          entries.push([field.key, choices[0]!.value])
          continue
        }
        if (field.required) return { action: "cancel" }
        continue
      }

      if (typeof rawVal !== "string") return { action: "cancel" }
      const matched = matchChoiceSelection(rawVal, choices, hasLiteralUnderscoreEmpty)
      if (matched) {
        entries.push([field.key, matched.value])
        if (field.companionKey && explicitCompanionText) {
          entries.push([field.companionKey, explicitCompanionText])
        }
        continue
      }

      // Unmatched custom string -> route to `<id>_other` companion if folded (#43233)
      const trimmedCustom = rawVal.trim()
      if (field.companionKey && trimmedCustom !== "") {
        if (otherChoice) {
          entries.push([field.key, otherChoice.value])
        } else if (field.required) {
          return { action: "cancel" }
        }
        entries.push([field.companionKey, trimmedCustom])
        continue
      }

      if (choices.length === 0) {
        entries.push([field.key, rawVal])
        continue
      }
      return { action: "cancel" }
    }

    if (kind === "multi_select") {
      if (
        (rawVal === undefined || rawVal === null || rawVal === "") &&
        !explicitCompanionText
      ) {
        if (field.required && (field.minItems ?? 0) > 0) return { action: "cancel" }
        if (rawVal === undefined || rawVal === null || rawVal === "") {
          if (field.required) {
            const minReq = field.minItems ?? 0
            if (minReq > 0) return { action: "cancel" }
            entries.push([field.key, []])
          }
          continue
        }
      }

      const rawItems: ReadonlyArray<unknown> = Array.isArray(rawVal)
        ? rawVal
        : typeof rawVal === "string" && rawVal !== ""
          ? [rawVal]
          : []

      const selectedValues: Array<string> = []
      const seenValues = new Set<string>()
      const customExtras: Array<string> = []

      for (const entry of rawItems) {
        if (typeof entry !== "string") return { action: "cancel" }
        const matched = matchChoiceSelection(entry, choices, hasLiteralUnderscoreEmpty)
        if (matched) {
          if (!seenValues.has(matched.value)) {
            seenValues.add(matched.value)
            selectedValues.push(matched.value)
          }
        } else if (field.companionKey && entry.trim() !== "") {
          customExtras.push(entry.trim())
        } else {
          return { action: "cancel" }
        }
      }

      if (explicitCompanionText) {
        customExtras.push(explicitCompanionText)
      }

      if (customExtras.length > 0 && field.companionKey) {
        if (otherChoice && !seenValues.has(otherChoice.value)) {
          seenValues.add(otherChoice.value)
          selectedValues.push(otherChoice.value)
        }
      }

      const minItems = field.minItems ?? 0
      const maxItems = field.maxItems ?? Number.POSITIVE_INFINITY
      if (selectedValues.length < minItems || selectedValues.length > maxItems) {
        return { action: "cancel" }
      }

      entries.push([field.key, selectedValues])
      if (customExtras.length > 0 && field.companionKey) {
        entries.push([field.companionKey, customExtras.join(", ")])
      }
      continue
    }

    // `kind === "text"` (#46667, #43380)
    const allowsEmpty = field.allowsEmpty ?? !(field.minLength !== undefined && field.minLength >= 1)
    if (rawVal === undefined || rawVal === null) {
      if (field.required) return { action: "cancel" }
      continue
    }
    if (typeof rawVal !== "string") {
      return { action: "cancel" }
    }
    if (rawVal === "") {
      if (!allowsEmpty) {
        if (field.required) return { action: "cancel" }
        // Optional text field with `minLength >= 1` skipped -> omit instead of sending `""` (#46667)
        continue
      }
      if (!field.required && !hasOwn) {
        continue
      }
    }
    if (field.minLength !== undefined && rawVal.length < field.minLength) {
      if (!field.required && rawVal === "") continue
      return { action: "cancel" }
    }
    entries.push([field.key, rawVal])
  }

  // Preserve extra explicit non-empty keys supplied in `answersByField` when `parsed.fields` was empty/partial
  if (hasExplicitFieldMap) {
    for (const [extraKey, extraVal] of Object.entries(rawByField)) {
      if (handledKeys.has(extraKey)) continue
      if (extraVal === undefined || extraVal === null || extraVal === "") continue
      entries.push([extraKey, extraVal])
    }
  }

  return {
    action: "accept",
    content: Object.fromEntries(entries)
  }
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

export const normalizeAntigravityStepStatus = (rawStatus: string): string => {
  const clean = rawStatus.trim().toLowerCase()
  if (!clean) return "pending"
  if (clean === "done" || clean === "completed") return "completed"
  if (clean === "in_progress" || clean === "in-progress" || clean === "running") return "in_progress"
  if (clean === "skipped" || clean === "cancelled" || clean === "canceled") return "skipped"
  if (clean === "failed" || clean === "error") return "failed"
  return clean
}

/**
 * Normalizes `plan` / `plan_update` payloads (`entries`, `markdown`, `file`) AND
 * Antigravity `update_steps` tool invocations (`rawInput.steps` / `steps`, `#41923`),
 * computing a canonical deduplication signature so identical consecutive plan updates
 * are suppressed.
 */
export const normalizeAntigravityPlanUpdate = (
  update: Readonly<Record<string, unknown>>
): NormalizedAntigravityPlan | null => {
  const su = asStr(update["sessionUpdate"]).trim()
  const isNativePlan = su === "plan" || su === "plan_update"
  const isToolUpdate = su === "tool_call" || su === "tool_call_update" || su === ""
  const rawInputObj = asObj(update["rawInput"]) ?? asObj(update["input"])
  const isUpdateSteps =
    isToolUpdate &&
    (isAntigravityUpdateStepsTool({
      rawName: asStr(update["name"] ?? update["toolName"]),
      rawTitle: asStr(update["title"]),
      rawInput: rawInputObj
    }) ||
      (su === "" && Array.isArray(update["steps"])))

  if (!isNativePlan && !isUpdateSteps) return null

  const rawEntries = isNativePlan
    ? Array.isArray(update["entries"])
      ? update["entries"]
      : []
    : Array.isArray(rawInputObj?.["steps"])
      ? (rawInputObj["steps"] as ReadonlyArray<unknown>)
      : Array.isArray(update["steps"])
        ? (update["steps"] as ReadonlyArray<unknown>)
        : []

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
    const rawStatus = asStr(rec["status"]).trim()
    const status = isUpdateSteps
      ? normalizeAntigravityStepStatus(rawStatus)
      : rawStatus === "done"
        ? "completed"
        : rawStatus || "pending"
    const priority = asStr(rec["priority"]).trim() || undefined
    entries.push({
      content,
      status,
      ...(priority ? { priority } : {})
    })
  }

  const markdown = isNativePlan
    ? asStr(update["markdown"] ?? update["planMarkdown"] ?? update["text"]).trim() || undefined
    : undefined
  const fileObj = isNativePlan ? asObj(update["file"]) : null
  const filePath = isNativePlan
    ? asStr(fileObj?.["path"] ?? fileObj?.["uri"] ?? update["filePath"]).trim() || undefined
    : undefined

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
