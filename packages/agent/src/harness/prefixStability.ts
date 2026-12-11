// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — IE-02 deterministic prompt/tool prefix canonicalization & Snapshot A key derivation #14645)
import crypto from "node:crypto"

export const QWEN4_SNAPSHOT_A_SCHEMA_VERSION = "qwen4-snap-a-v1"
export const QWEN4_MMAP_MAGIC = "QW4PMMAP"
export const MAX_DYNAMIC_NAMESPACE_LOOKUP_BYTES = 8_192

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * Recursively canonicalizes a JSON value with lexicographically sorted object keys
 * so semantically identical tool schemas or payloads serialize to 100% identical UTF-8 bytes.
 */
export const canonicalizeJsonForPrefix = (value: unknown): unknown => {
  if (value === null || value === undefined) return null
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonForPrefix(item))
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) {
      const propVal = value[key]
      if (propVal === undefined) continue
      out[key] = canonicalizeJsonForPrefix(propVal)
    }
    return out
  }
  return String(value)
}

/**
 * Canonicalizes a JSON Schema node for tool parameter declarations:
 * - Drops dialect `$schema` metadata keys that vary across schema generators.
 * - Sorts `required` string arrays deterministically.
 * - Normalizes `additionalProperties` on `type: "object"` nodes (`false` unless explicitly `true` or schema object)
 *   so `Schema.toJsonSchemaDocument(s)` and `Schema.toJsonSchemaDocument(s, { onExcessProperty: "error" })`
 *   produce byte-identical tool schemas across prewarm and live OpenCode turns.
 * - Recursively sorts all object keys lexicographically.
 */
const canFlattenAllOf = (
  allOf: ReadonlyArray<Record<string, unknown>>,
  parent: Record<string, unknown>
): boolean => {
  const keys = new Set(Object.keys(parent).filter((key) => key !== "allOf"))
  return allOf.every((item) =>
    Object.keys(item).every((key) => {
      if (keys.has(key)) return false
      keys.add(key)
      return true
    })
  )
}

const flattenSchemaAllOfAndSafeInts = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => flattenSchemaAllOfAndSafeInts(item))
  }
  if (!isPlainObject(value)) {
    return value
  }
  const isInteger = value["type"] === "integer"
  const schema: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (
      isInteger &&
      ((key === "minimum" && item === Number.MIN_SAFE_INTEGER) ||
        (key === "maximum" && item === Number.MAX_SAFE_INTEGER))
    ) {
      continue
    }
    schema[key] = flattenSchemaAllOfAndSafeInts(item)
  }
  const allOf = schema["allOf"]
  if (
    !Array.isArray(allOf) ||
    !allOf.every(isPlainObject) ||
    !canFlattenAllOf(allOf, schema)
  ) {
    return schema
  }
  const { allOf: _omitAllOf, ...rest } = schema
  return flattenSchemaAllOfAndSafeInts({
    ...Object.assign({}, ...allOf),
    ...rest
  })
}

const parseLocalDefsRefName = (ref: string): string | undefined => {
  if (!ref.startsWith("#/$defs/")) return undefined
  const raw = ref.slice("#/$defs/".length)
  if (raw.length === 0 || raw.includes("/")) return undefined
  try {
    return decodeURIComponent(raw).replace(/~1/g, "/").replace(/~0/g, "~")
  } catch {
    return raw.replace(/~1/g, "/").replace(/~0/g, "~")
  }
}

const inlineLocalSchemaRefs = (
  value: unknown,
  definitions?: Record<string, unknown>,
  seen: ReadonlySet<string> = new Set()
): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => inlineLocalSchemaRefs(item, definitions, seen))
  }
  if (!isPlainObject(value)) {
    return value
  }
  const localDefs =
    definitions ?? (isPlainObject(value["$defs"]) ? value["$defs"] : undefined)
  if (typeof value["$ref"] === "string" && localDefs) {
    const defName = parseLocalDefsRefName(value["$ref"])
    if (defName && !seen.has(defName) && Object.prototype.hasOwnProperty.call(localDefs, defName)) {
      const target = localDefs[defName]
      if (target !== undefined) {
        const { $ref: _omitRef, ...rest } = value
        const nextSeen = new Set(seen)
        nextSeen.add(defName)
        const resolvedTarget = inlineLocalSchemaRefs(target, localDefs, nextSeen)
        const resolvedSiblings = inlineLocalSchemaRefs(rest, localDefs, seen)
        if (!isPlainObject(resolvedTarget) || !isPlainObject(resolvedSiblings)) {
          return resolvedTarget
        }
        const noConflict = Object.keys(resolvedTarget).every((k) => !(k in resolvedSiblings))
        if (noConflict) {
          return { ...resolvedTarget, ...resolvedSiblings }
        }
        return { allOf: [resolvedTarget, resolvedSiblings] }
      }
    }
  }
  const out: Record<string, unknown> = {}
  for (const [k, item] of Object.entries(value)) {
    out[k] = inlineLocalSchemaRefs(item, localDefs, seen)
  }
  return out
}

const hasRemainingLocalSchemaRef = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.some(hasRemainingLocalSchemaRef)
  if (!isPlainObject(value)) return false
  if (typeof value["$ref"] === "string" && value["$ref"].startsWith("#/$defs/")) {
    return true
  }
  return Object.values(value).some(hasRemainingLocalSchemaRef)
}

const dropResolvedSchemaDefs = (value: unknown): unknown => {
  if (!isPlainObject(value) || hasRemainingLocalSchemaRef(value)) {
    return value
  }
  const { $defs: _omitDefs, ...rest } = value
  return rest
}

export const canonicalizeJsonSchemaForPrefix = (rawSchema: unknown): Record<string, unknown> => {
  if (!isPlainObject(rawSchema)) {
    return { additionalProperties: false, properties: {}, type: "object" }
  }

  const preNormalized = dropResolvedSchemaDefs(
    inlineLocalSchemaRefs(flattenSchemaAllOfAndSafeInts(rawSchema))
  )

  const visit = (node: unknown): unknown => {
    if (node === null || node === undefined) return null
    if (typeof node === "string" || typeof node === "number" || typeof node === "boolean") {
      return node
    }
    if (Array.isArray(node)) {
      return node.map((item) => visit(item))
    }
    if (!isPlainObject(node)) {
      return String(node)
    }

    const working: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(node)) {
      if (k === "$schema" || v === undefined) continue
      if (k === "required" && Array.isArray(v)) {
        const sortedReq = [
          ...new Set(v.filter((item): item is string => typeof item === "string"))
        ].sort()
        working["required"] = sortedReq
        continue
      }
      working[k] = visit(v)
    }

    if (working["type"] === "object" && isPlainObject(working["properties"])) {
      if (working["additionalProperties"] === undefined) {
        working["additionalProperties"] = false
      }
    }

    const sortedOut: Record<string, unknown> = {}
    for (const key of Object.keys(working).sort()) {
      sortedOut[key] = working[key]
    }
    return sortedOut
  }

  const normalized = visit(preNormalized)
  return isPlainObject(normalized)
    ? normalized
    : { additionalProperties: false, properties: {}, type: "object" }
}

export interface CanonicalOpenAiFunctionTool {
  readonly type: "function"
  readonly function: {
    readonly name: string
    readonly description: string
    readonly parameters: Record<string, unknown>
  }
}

/**
 * Deterministically sorts and canonicalizes an OpenAI-compatible `tools` array (or map)
 * into `{ type: "function", function: { name, description, parameters } }` entries sorted
 * by `function.name` with lexicographically sorted JSON Schema keys.
 *
 * Guarantees `chat-encode.coax` (`q4_render_tools_block` -> `q4_w_json_dumps`) emits
 * 100% byte-identical `<tools>...</tools>` tokens across prewarm and Turns 1..N.
 */
export const canonicalizeOpenAiToolsForPrefix = (
  rawTools: unknown
): ReadonlyArray<CanonicalOpenAiFunctionTool> => {
  const items: Array<unknown> = []
  if (Array.isArray(rawTools)) {
    items.push(...rawTools)
  } else if (isPlainObject(rawTools)) {
    for (const [key, val] of Object.entries(rawTools)) {
      if (isPlainObject(val)) {
        items.push({ name: key, ...val })
      }
    }
  } else {
    return []
  }

  const byName = new Map<string, CanonicalOpenAiFunctionTool>()
  for (const item of items) {
    if (!isPlainObject(item)) continue
    if (item["type"] === "custom") continue
    const fnObj = isPlainObject(item["function"]) ? item["function"] : item
    const name = typeof fnObj["name"] === "string" ? fnObj["name"].trim() : ""
    if (!name) continue
    const description = typeof fnObj["description"] === "string" ? fnObj["description"] : ""
    const rawParams = fnObj["parameters"] ?? fnObj["inputSchema"] ?? item["parameters"] ?? item["inputSchema"]
    const parameters = canonicalizeJsonSchemaForPrefix(rawParams)
    byName.set(name, {
      type: "function",
      function: {
        name,
        description,
        parameters
      }
    })
  }

  return [...byName.keys()].sort().map((name) => byName.get(name)!)
}

const LEADING_INLINE_THINK_RE = /^\s*<think>([\s\S]*?)<\/think>([\s\S]*)$/

/**
 * Normalizes OpenAI-compatible `messages[]` for Qwen4 `chat-encode.coax` `Snapshot B` parity:
 * - Preserves `reasoning_content` untouched when present.
 * - Extracts any stray leading `<think>...</think>` block embedded inside `assistant.content`
 *   into `reasoning_content` when `reasoning_content` is absent/empty so `<think>...</think>`
 *   framing matches `qwen4-serve.c`'s canonical `Snapshot B` save point 1-for-1.
 * - Normalizes empty/whitespace-only `assistant.content` alongside non-empty `tool_calls` to `null`
 *   (matching `qwen4-serve.c` canonical assistant turn encoding) without touching `tool_calls[].function.arguments`
 *   key order (which must match the model's emitted `<parameter=KEY>` sequence).
 */
export const normalizeQwen4MessagesForPrefix = (
  rawMessages: ReadonlyArray<unknown>
): { readonly messages: ReadonlyArray<unknown>; readonly changed: boolean } => {
  let changed = false
  const nextMessages = rawMessages.map((entry) => {
    if (!isPlainObject(entry)) return entry
    if (entry["role"] !== "assistant") return entry

    let entryChanged = false
    let nextContent = entry["content"]
    let nextReasoning = entry["reasoning_content"]
    const hasReasoning =
      typeof nextReasoning === "string" && nextReasoning.trim().length > 0

    if (!hasReasoning && typeof nextContent === "string" && nextContent.includes("</think>")) {
      const match = LEADING_INLINE_THINK_RE.exec(nextContent)
      if (match) {
        const extractedReason = (match[1] ?? "").trim()
        const remainder = match[2] ?? ""
        if (extractedReason.length > 0) {
          nextReasoning = extractedReason
          nextContent = remainder
          entryChanged = true
        }
      }
    }

    const hasToolCalls = Array.isArray(entry["tool_calls"]) && entry["tool_calls"].length > 0
    if (hasToolCalls && typeof nextContent === "string" && nextContent.trim().length === 0) {
      nextContent = null
      entryChanged = true
    }

    if (!entryChanged) return entry
    changed = true
    const cloned: Record<string, unknown> = { ...entry, content: nextContent }
    if (typeof nextReasoning === "string" && nextReasoning.length > 0) {
      cloned["reasoning_content"] = nextReasoning
    }
    return cloned
  })

  return { messages: changed ? nextMessages : rawMessages, changed }
}

/**
 * Derives a deterministic, non-PII 32-hex-char `X-Psionic-Cache-Salt` for multi-tenant
 * cloud/remote Psionic endpoints (`confidential/psionic-qwen4` & `oa-serve-*`) so every
 * turn in a session routes to and hits the same salted `G1/G2` prefix snapshot slot.
 */
export const deriveStableSessionCacheSalt = (
  sessionId: string,
  workspaceScope = ""
): string => {
  const cleanSid = sessionId.trim()
  if (!cleanSid) return ""
  return crypto
    .createHash("sha256")
    .update(`oa-psionic-cache-salt-v1:${workspaceScope.trim()}:${cleanSid}`, "utf8")
    .digest("hex")
    .slice(0, 32)
}

export interface Qwen4SnapshotAKeyInput {
  readonly modelIdentityKey: string
  readonly backend: string
  readonly mtpActive: boolean
  readonly mmprojActive?: boolean | undefined
  readonly loraKey?: string | null | undefined
  readonly chatTemplateSha256?: string | null | undefined
  readonly reasoningEffort: string
  readonly systemPrompt: string
  readonly tools: ReadonlyArray<unknown>
}

/**
 * Computes the deterministic SHA-256 key for a persisted local Desktop `Snapshot A`
 * mmap file (`~/.openagents/cache/psionic/prefix-<sha256>.bin`), automatically invalidating
 * whenever the GGUF model identity, LoRA adapter, chat template, reasoning effort, static
 * system prompt, or canonical tool schemas change.
 */
export const computeQwen4SnapshotASha256 = (input: Qwen4SnapshotAKeyInput): string => {
  const canonicalTools = canonicalizeOpenAiToolsForPrefix(input.tools)
  const payload = JSON.stringify({
    v: QWEN4_SNAPSHOT_A_SCHEMA_VERSION,
    model: input.modelIdentityKey.trim(),
    backend: input.backend.trim().toLowerCase(),
    mtp: input.mtpActive === true,
    mmproj: input.mmprojActive === true,
    lora: (input.loraKey ?? "").trim(),
    tpl: (input.chatTemplateSha256 ?? "").trim(),
    effort: input.reasoningEffort.trim().toLowerCase(),
    system: input.systemPrompt,
    tools: canonicalTools
  })
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex")
}

export const formatInitialSessionContextBlock = (sections: {
  readonly gitSnapshotSection?: string | undefined
  readonly pinnedContext?: string | undefined
  readonly activeMemorySection?: string | undefined
  readonly terminalsDir?: string | undefined
  readonly sessionStoreDir?: string | undefined
}): string => {
  const parts: Array<string> = []
  if (sections.pinnedContext?.trim()) {
    parts.push(`# Pinned Workspace Context\n${sections.pinnedContext.trim()}`)
  }
  if (sections.activeMemorySection?.trim()) {
    parts.push(sections.activeMemorySection.trim())
  }
  if (sections.gitSnapshotSection?.trim()) {
    parts.push(sections.gitSnapshotSection.trim())
  }
  const sessionPaths: Array<string> = []
  if (sections.terminalsDir?.trim()) {
    sessionPaths.push(`Active terminal mirrors (read-only YAML status + scrollback): ${sections.terminalsDir.trim()}`)
  }
  if (sections.sessionStoreDir?.trim()) {
    sessionPaths.push(`Persistent session file store: ${sections.sessionStoreDir.trim()}`)
  }
  if (sessionPaths.length > 0) {
    parts.push(sessionPaths.join("\n"))
  }
  if (parts.length === 0) return ""
  return `<session_context>\n${parts.join("\n\n")}\n</session_context>`
}

export const prependInitialSessionContextToFirstMessage = <M>(
  firstMsg: M,
  sessionContextBlock: string
): M => {
  const cleanBlock = sessionContextBlock.trim()
  if (!cleanBlock || !isPlainObject(firstMsg)) return firstMsg
  const rec = firstMsg as Record<string, unknown>
  if (rec["role"] !== "user") return firstMsg

  const content = rec["content"]
  if (typeof content === "string") {
    if (content.includes("<session_context>")) return firstMsg
    return {
      ...rec,
      content: `${cleanBlock}\n\n${content}`
    } as unknown as M
  }
  if (Array.isArray(content)) {
    const alreadyHas = content.some(
      (part) =>
        isPlainObject(part) &&
        typeof part["text"] === "string" &&
        part["text"].includes("<session_context>")
    )
    if (alreadyHas) return firstMsg
    const nextParts = [...content]
    const firstTextIdx = nextParts.findIndex(
      (part) => isPlainObject(part) && part["type"] === "text" && typeof part["text"] === "string"
    )
    if (firstTextIdx >= 0) {
      const target = nextParts[firstTextIdx] as Record<string, unknown>
      nextParts[firstTextIdx] = {
        ...target,
        text: `${cleanBlock}\n\n${target["text"] as string}`
      }
    } else {
      nextParts.unshift({ type: "text", text: cleanBlock })
    }
    return {
      ...rec,
      content: nextParts
    } as unknown as M
  }
  return firstMsg
}

/**
 * Compacts a JSON Schema object for `get_dynamic_tools({ namespace })` overview responses
 * so multi-tool namespace lookups stay well below `MAX_DYNAMIC_NAMESPACE_LOOKUP_BYTES` (`8 KiB`)
 * instead of dumping `25.5 KB` of pretty-printed AST definitions mid-conversation (#14645).
 */
export const compactDynamicToolSchemaForLookup = (
  rawSchema: Readonly<Record<string, unknown>>,
  maxPropDescChars = 96
): Record<string, unknown> => {
  const canonical = canonicalizeJsonSchemaForPrefix(rawSchema)
  const slimNode = (node: unknown, depth: number): unknown => {
    if (!isPlainObject(node)) {
      return Array.isArray(node) ? node.map((el) => slimNode(el, depth + 1)) : node
    }
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(node)) {
      if (key === "$schema" || key === "additionalProperties" || key === "title") continue
      const val = node[key]
      if (key === "description" && typeof val === "string" && depth > 0) {
        const singleLine = val.replace(/\s+/g, " ").trim()
        out[key] =
          singleLine.length <= maxPropDescChars
            ? singleLine
            : `${singleLine.slice(0, Math.max(24, maxPropDescChars - 1)).trimEnd()}…`
        continue
      }
      out[key] = slimNode(val, depth + 1)
    }
    return out
  }
  const slimmed = slimNode(canonical, 0)
  return isPlainObject(slimmed) ? slimmed : { type: "object", properties: {} }
}
