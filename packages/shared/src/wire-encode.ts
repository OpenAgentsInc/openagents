// Zero-dependency Owner -> Worker JSON-line encoders (coax/lib/agent/engine/mcworker-wire.coax).
// Kept dependency-free so standalone Linux Sandbox Bridge (`src/sandbox/bridge-server.ts`)
// runs on pure Node 22 with zero `node_modules`.

export const IMAGE_ATTACHMENT_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif"
] as const

export type ImageAttachmentMimeTypeWire = (typeof IMAGE_ATTACHMENT_MIME_TYPES)[number]

export const MAX_IMAGE_ATTACHMENTS = 4
export const MAX_IMAGE_BASE64_BYTES = 524_288
export const MAX_DOCUMENT_ATTACHMENTS = 2
export const MAX_DOCUMENT_BASE64_BYTES = 8_500_000 // ~6.3 MiB decoded PDF
export const MAX_PERSISTED_ATTACHMENTS_JSON_BYTES = 100_000

export interface DocumentAttachmentWire {
  readonly name: string
  readonly mimeType: "application/pdf"
  readonly data: string
  readonly sizeBytes?: number | undefined
}

export const sanitizeDocumentAttachments = (
  raw: unknown,
  maxCount = MAX_DOCUMENT_ATTACHMENTS
): ReadonlyArray<DocumentAttachmentWire> => {
  if (!Array.isArray(raw) || raw.length === 0) return []
  const out: Array<DocumentAttachmentWire> = []
  for (let i = 0; i < raw.length && out.length < maxCount; i += 1) {
    const item = raw[i]
    if (typeof item !== "object" || item === null) continue
    const rec = item as Record<string, unknown>
    const rawMime =
      typeof rec["mimeType"] === "string"
        ? rec["mimeType"].trim().toLowerCase()
        : typeof rec["mime_type"] === "string"
          ? rec["mime_type"].trim().toLowerCase()
          : ""
    if (rawMime !== "application/pdf") continue
    const data = typeof rec["data"] === "string" ? stripDataUrlPrefix(rec["data"]) : ""
    if (data.length === 0 || data.length > MAX_DOCUMENT_BASE64_BYTES) continue
    if (!/^[A-Za-z0-9+/=_-]+$/.test(data)) continue
    const rawName = typeof rec["name"] === "string" ? rec["name"].trim() : ""
    const name = rawName.length > 0 ? rawName.slice(0, 140) : `document-${out.length + 1}.pdf`
    const sizeBytes =
      typeof rec["sizeBytes"] === "number" && Number.isFinite(rec["sizeBytes"]) && rec["sizeBytes"] > 0
        ? Math.round(rec["sizeBytes"])
        : undefined
    out.push({
      name,
      mimeType: "application/pdf",
      data,
      ...(sizeBytes !== undefined ? { sizeBytes } : {})
    })
  }
  return out
}

export interface ImageAttachmentWire {
  readonly id: string
  readonly name: string
  readonly mimeType: ImageAttachmentMimeTypeWire
  readonly data: string
  readonly previewData?: string | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly sizeBytes?: number | undefined
}

export const defaultImagePrompt = (count: number): string =>
  count > 1 ? "Analyze the attached images." : "Analyze the attached image."

export const isSupportedImageMimeType = (mime: string): mime is ImageAttachmentMimeTypeWire =>
  mime === "image/png" || mime === "image/jpeg" || mime === "image/webp" || mime === "image/gif"

const stripDataUrlPrefix = (raw: string): string => {
  const trimmed = raw.trim()
  if (trimmed.startsWith("data:")) {
    const comma = trimmed.indexOf(",")
    if (comma !== -1) return trimmed.slice(comma + 1).trim()
  }
  return trimmed
}

const isPlausibleBase64 = (value: string): boolean =>
  value.length > 0 && value.length <= MAX_IMAGE_BASE64_BYTES && /^[A-Za-z0-9+/=_-]+$/.test(value)

export const sanitizeImageAttachments = (
  raw: unknown,
  maxCount = MAX_IMAGE_ATTACHMENTS
): ReadonlyArray<ImageAttachmentWire> => {
  if (!Array.isArray(raw) || raw.length === 0) return []
  const out: Array<ImageAttachmentWire> = []
  for (let i = 0; i < raw.length && out.length < maxCount; i += 1) {
    const item = raw[i]
    if (typeof item !== "object" || item === null) continue
    const rec = item as Record<string, unknown>
    const rawMime =
      typeof rec["mimeType"] === "string"
        ? rec["mimeType"].trim().toLowerCase()
        : typeof rec["mime_type"] === "string"
          ? rec["mime_type"].trim().toLowerCase()
          : ""
    const mimeType = rawMime === "image/jpg" ? "image/jpeg" : rawMime
    if (!isSupportedImageMimeType(mimeType)) continue
    const data = typeof rec["data"] === "string" ? stripDataUrlPrefix(rec["data"]) : ""
    if (!isPlausibleBase64(data)) continue
    const rawName = typeof rec["name"] === "string" ? rec["name"].trim() : ""
    const name = rawName.length > 0 ? rawName.slice(0, 120) : `image-${out.length + 1}`
    const rawId = typeof rec["id"] === "string" ? rec["id"].trim() : ""
    const id = rawId.length > 0 ? rawId.slice(0, 64) : `att-${out.length + 1}`
    const rawPreview =
      typeof rec["previewData"] === "string" ? stripDataUrlPrefix(rec["previewData"]) : ""
    const previewData =
      rawPreview.length > 0 && rawPreview.length <= 65_536 && /^[A-Za-z0-9+/=_-]+$/.test(rawPreview)
        ? rawPreview
        : undefined
    const width =
      typeof rec["width"] === "number" && Number.isFinite(rec["width"]) && rec["width"] > 0
        ? Math.round(rec["width"])
        : undefined
    const height =
      typeof rec["height"] === "number" && Number.isFinite(rec["height"]) && rec["height"] > 0
        ? Math.round(rec["height"])
        : undefined
    const sizeBytes =
      typeof rec["sizeBytes"] === "number" && Number.isFinite(rec["sizeBytes"]) && rec["sizeBytes"] > 0
        ? Math.round(rec["sizeBytes"])
        : undefined
    out.push({
      id,
      name,
      mimeType,
      data,
      ...(previewData !== undefined ? { previewData } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(sizeBytes !== undefined ? { sizeBytes } : {})
    })
  }
  return out
}

/**
 * Produces a compact attachment list safe for durable persistence in Convex `turnEvents.toolArgs`
 * (strictly bounded under `MAX_PERSISTED_ATTACHMENTS_JSON_BYTES` so reload & shared team views
 * always render crisp image thumbnails without risking Convex document/inline caps).
 */
export const buildPersistedAttachments = (
  attachments: ReadonlyArray<ImageAttachmentWire>,
  maxJsonBytes = MAX_PERSISTED_ATTACHMENTS_JSON_BYTES
): ReadonlyArray<ImageAttachmentWire> => {
  if (attachments.length === 0) return []
  const compact = attachments.map((att): ImageAttachmentWire => ({
    id: att.id,
    name: att.name,
    mimeType: att.previewData ? "image/jpeg" : att.mimeType,
    data: att.previewData ?? att.data,
    ...(att.width !== undefined ? { width: att.width } : {}),
    ...(att.height !== undefined ? { height: att.height } : {}),
    ...(att.sizeBytes !== undefined ? { sizeBytes: att.sizeBytes } : {})
  }))
  const fullJson = JSON.stringify({ attachments: compact })
  if (fullJson.length <= maxJsonBytes) return compact

  // Keep as many thumbnails as fit within the byte budget
  const kept: Array<ImageAttachmentWire> = []
  for (const item of compact) {
    const candidate = [...kept, item]
    if (JSON.stringify({ attachments: candidate }).length <= maxJsonBytes) {
      kept.push(item)
    }
  }
  return kept
}

export const ATTACHMENTS_TOOL_NAME = "attachments"

export const encodeAttachmentsToolArgs = (
  attachments: ReadonlyArray<ImageAttachmentWire>
): string | undefined => {
  const persisted = buildPersistedAttachments(attachments)
  if (persisted.length === 0) return undefined
  return JSON.stringify({ attachments: persisted })
}

export const decodeAttachmentsToolArgs = (
  toolName: string,
  toolArgs: string
): ReadonlyArray<ImageAttachmentWire> => {
  if (toolName !== ATTACHMENTS_TOOL_NAME || toolArgs.trim().length === 0) return []
  try {
    const parsed = JSON.parse(toolArgs) as Record<string, unknown>
    return sanitizeImageAttachments(parsed["attachments"])
  } catch {
    return []
  }
}

export interface TaskWireOptions {
  readonly task: string
  readonly session: string
  readonly cwd: string
  readonly gated?: boolean | undefined
  readonly local?: boolean | undefined
  readonly model?: string | undefined
  readonly effort?: string | undefined
  readonly mode?: string | undefined
  readonly attachments?: ReadonlyArray<ImageAttachmentWire> | undefined
  readonly documentAttachments?: ReadonlyArray<DocumentAttachmentWire> | undefined
}

export const encodeTaskLine = (opts: TaskWireOptions): string => {
  const cleanAttachments = opts.attachments ? sanitizeImageAttachments(opts.attachments) : []
  const cleanDocuments = opts.documentAttachments
    ? sanitizeDocumentAttachments(opts.documentAttachments)
    : []
  const taskText =
    opts.task.trim().length > 0
      ? opts.task
      : cleanAttachments.length > 0
        ? defaultImagePrompt(cleanAttachments.length)
        : cleanDocuments.length > 0
          ? "Analyze the attached PDF document."
          : opts.task
  const payload: Record<string, unknown> = {
    task: taskText,
    session: opts.session,
    cwd: opts.cwd
  }
  if (opts.gated) payload["gated"] = true
  if (opts.local) payload["local"] = true
  if (opts.model && opts.model.length > 0) payload["model"] = opts.model
  if (opts.effort && opts.effort.length > 0) payload["effort"] = opts.effort
  if (opts.mode && opts.mode.length > 0) payload["mode"] = opts.mode
  if (cleanAttachments.length > 0 || cleanDocuments.length > 0) {
    payload["attachments"] = [
      ...cleanAttachments.map((att) => ({
        name: att.name,
        mime_type: att.mimeType,
        data: att.data
      })),
      ...cleanDocuments.map((doc) => ({
        name: doc.name,
        mime_type: doc.mimeType,
        data: doc.data
      }))
    ]
  }
  return `${JSON.stringify(payload)}\n`
}

export const encodeAnswerLine = (opts: {
  readonly answer: boolean
  readonly ticket: number
  readonly why?: string | undefined
  readonly option?: string | undefined
}): string => {
  const payload: Record<string, unknown> = {
    answer: opts.answer,
    ticket: opts.ticket
  }
  if (opts.why && opts.why.length > 0) payload["why"] = opts.why
  if (opts.option && opts.option.length > 0) payload["option"] = opts.option
  return `${JSON.stringify(payload)}\n`
}

export const encodeSteerLine = (opts: {
  readonly id: string
  readonly steer: string
  readonly turn?: number | undefined
}): string => {
  const payload: Record<string, unknown> = {
    steer: opts.steer,
    id: opts.id
  }
  if (opts.turn !== undefined && opts.turn > 0) payload["turn"] = opts.turn
  return `${JSON.stringify(payload)}\n`
}

export const MAX_PINNED_CONTEXT_BYTES = 24_576

const sliceUtf8Bytes = (text: string, maxBytes: number): string => {
  if (maxBytes <= 0 || text.length === 0) return ""
  const buf = Buffer.from(text, "utf8")
  if (buf.byteLength <= maxBytes) return text
  let end = maxBytes
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1
  }
  return buf.subarray(0, end).toString("utf8")
}

export interface PinnedMemoryFactInput {
  readonly scope: string
  readonly key: string
  readonly version: number
  readonly text: string
  readonly state?: string | undefined
  readonly ownerKey?: string | undefined
}

export interface PinnedMemoryConflictVersionInput {
  readonly version: number
  readonly text: string
}

export interface PinnedMemoryConflictInput {
  readonly scope: string
  readonly key: string
  readonly versions: ReadonlyArray<PinnedMemoryConflictVersionInput>
  readonly ownerKey?: string | undefined
}

export interface PinnedMemoryContextInput {
  readonly facts?: ReadonlyArray<PinnedMemoryFactInput> | undefined
  readonly conflicts?: ReadonlyArray<PinnedMemoryConflictInput> | undefined
  readonly memoryProxyAvailable?: boolean | undefined
  readonly maxBytes?: number | undefined
}

const MEMORY_PROXY_INSTRUCTION =
  "Cloud Memory Ledger loopback proxy: GET/POST/PATCH/DELETE `$OA_SANDBOX_MEMORY_URL/facts` and GET `$OA_SANDBOX_MEMORY_URL/verify` with header `x-oa-session-secret: $OA_SANDBOX_MEMORY_SECRET` (credentials stay isolated in the control plane; never store API keys, tokens, or secrets)."

const formatInlineMemoryText = (raw: string): string =>
  raw.trim().replace(/\r\n?/g, "\n").replace(/\n/g, "\n  ")

/**
 * Formats non-evictable verified memory facts & explicit unresolved conflicts for `MWW_PINNED`
 * (`openagents#14172`), strictly bounded to `maxBytes` (default `MAX_PINNED_CONTEXT_BYTES`).
 * Defensively excludes any redacted/empty facts, non-`"current"` states, and conflicting keys
 * from `# Active Verified Memory Facts`.
 */
export const formatPinnedMemoryContext = (input: PinnedMemoryContextInput): string => {
  const limit = input.maxBytes ?? MAX_PINNED_CONTEXT_BYTES
  if (limit <= 0) return ""

  const rawConflicts = input.conflicts ?? []
  const validConflicts: Array<{
    readonly scope: string
    readonly ownerKey: string
    readonly key: string
    readonly versions: ReadonlyArray<{ readonly version: number; readonly text: string }>
  }> = []
  const conflictSlots = new Set<string>()
  const conflictScopeKeys = new Set<string>()

  for (const c of rawConflicts) {
    const scope = c.scope.trim()
    const key = c.key.trim()
    const ownerKey = (c.ownerKey ?? "").trim()
    if (scope.length === 0 || key.length === 0) continue
    const versions = c.versions
      .map((v) => ({ version: v.version, text: v.text.trim() }))
      .filter((v) => v.text.length > 0)
    if (versions.length === 0) continue
    validConflicts.push({ scope, ownerKey, key, versions })
    conflictScopeKeys.add(`${scope}\0${key}`)
    if (ownerKey.length > 0) {
      conflictSlots.add(`${scope}\0${ownerKey}\0${key}`)
    }
  }

  const validFacts: Array<{
    readonly scope: string
    readonly key: string
    readonly version: number
    readonly text: string
  }> = []

  for (const f of input.facts ?? []) {
    if (f.state !== undefined && f.state !== "current") continue
    const scope = f.scope.trim()
    const key = f.key.trim()
    const text = f.text.trim()
    if (scope.length === 0 || key.length === 0 || text.length === 0) continue
    const ownerKey = (f.ownerKey ?? "").trim()
    if (
      (ownerKey.length > 0 && conflictSlots.has(`${scope}\0${ownerKey}\0${key}`)) ||
      (ownerKey.length === 0 && conflictScopeKeys.has(`${scope}\0${key}`))
    ) {
      continue
    }
    validFacts.push({ scope, key, version: f.version, text })
  }

  const proxyNote = input.memoryProxyAvailable === true ? MEMORY_PROXY_INSTRUCTION : ""
  if (validFacts.length === 0 && validConflicts.length === 0 && proxyNote.length === 0) {
    return ""
  }

  const proxyBytes = proxyNote.length > 0 ? Buffer.byteLength(proxyNote, "utf8") : 0
  const maxConflictBudget =
    validConflicts.length === 0
      ? 0
      : validFacts.length === 0
        ? Math.max(0, limit - (proxyBytes > 0 ? proxyBytes + 2 : 0))
        : Math.max(
            0,
            Math.min(
              Math.floor(limit * 0.4),
              limit - (proxyBytes > 0 ? proxyBytes + 2 : 0) - 128
            )
          )

  let conflictsSection = ""
  if (validConflicts.length > 0 && maxConflictBudget > 0) {
    const conflictHeader =
      '# Memory Conflicts Requiring Resolution\nThe following keys have conflicting live versions and are withheld from verified facts until settled via revise with reason "resolve":'
    const lines: Array<string> = [conflictHeader]
    let usedBytes = Buffer.byteLength(conflictHeader, "utf8")
    let omittedConflicts = 0

    for (let i = 0; i < validConflicts.length; i += 1) {
      const c = validConflicts[i]!
      const blockLines: Array<string> = [`- [${c.scope}] ${c.key}:`]
      for (const v of c.versions) {
        const preview = sliceUtf8Bytes(formatInlineMemoryText(v.text), 512)
        blockLines.push(`  - v${v.version}: ${preview}`)
      }
      const block = blockLines.join("\n")
      const blockBytes = Buffer.byteLength(block, "utf8") + 1
      if (usedBytes + blockBytes <= maxConflictBudget) {
        lines.push(block)
        usedBytes += blockBytes
      } else {
        omittedConflicts = validConflicts.length - i
        break
      }
    }
    if (omittedConflicts > 0) {
      const note = `… (+${omittedConflicts} more memory conflicts omitted to fit budget)`
      if (usedBytes + Buffer.byteLength(note, "utf8") + 1 <= maxConflictBudget) {
        lines.push(note)
      }
    }
    conflictsSection = lines.join("\n")
  }

  const conflictsBytes = conflictsSection.length > 0 ? Buffer.byteLength(conflictsSection, "utf8") : 0
  const overhead =
    (conflictsBytes > 0 ? conflictsBytes + 2 : 0) + (proxyBytes > 0 ? proxyBytes + 2 : 0)
  const factsBudget = Math.max(0, limit - overhead)

  let factsSection = ""
  if (validFacts.length > 0 && factsBudget > 0) {
    const factsHeader = "# Active Verified Memory Facts"
    const headerBytes = Buffer.byteLength(factsHeader, "utf8")
    if (headerBytes < factsBudget) {
      const lines: Array<string> = [factsHeader]
      let usedBytes = headerBytes
      let omittedFacts = 0

      for (let i = 0; i < validFacts.length; i += 1) {
        const f = validFacts[i]!
        const line = `- [${f.scope}] ${f.key} (v${f.version}): ${formatInlineMemoryText(f.text)}`
        const lineBytes = Buffer.byteLength(line, "utf8") + 1
        if (usedBytes + lineBytes <= factsBudget) {
          lines.push(line)
          usedBytes += lineBytes
        } else if (i === 0) {
          const ellipsis = "…"
          const avail = Math.max(0, factsBudget - usedBytes - 1 - Buffer.byteLength(ellipsis, "utf8"))
          if (avail > 16) {
            lines.push(`${sliceUtf8Bytes(line, avail)}${ellipsis}`)
            usedBytes = factsBudget
          }
          omittedFacts = validFacts.length - 1
          break
        } else {
          omittedFacts = validFacts.length - i
          break
        }
      }

      if (omittedFacts > 0) {
        const note = `… (+${omittedFacts} more verified facts omitted to fit budget)`
        if (usedBytes + Buffer.byteLength(note, "utf8") + 1 <= factsBudget) {
          lines.push(note)
        }
      }
      if (lines.length > 1) {
        factsSection = lines.join("\n")
      }
    }
  } else if (validFacts.length === 0 && validConflicts.length === 0 && proxyNote.length > 0) {
    const emptyHeader = "# Active Verified Memory Facts\n(No active verified memory facts yet.)"
    if (Buffer.byteLength(emptyHeader, "utf8") <= factsBudget) {
      factsSection = emptyHeader
    }
  }

  const parts = [factsSection, conflictsSection, proxyNote].filter((p) => p.length > 0)
  if (parts.length === 0) return ""
  const combined = parts.join("\n\n")
  if (Buffer.byteLength(combined, "utf8") <= limit) return combined
  return sliceUtf8Bytes(combined, limit)
}

export interface PinnedProjectContextInput {
  readonly projectName: string
  readonly goal?: string | null | undefined
  readonly instructions?: string | null | undefined
  readonly memoryDoc?: string | null | undefined
  readonly memory?: PinnedMemoryContextInput | undefined
  readonly libraryItems?: ReadonlyArray<{
    readonly folder: string
    readonly title: string
    readonly summary: string
  }> | undefined
  readonly liveConnectors?: ReadonlyArray<{
    readonly id?: string | undefined
    readonly name: string
    readonly category: string
    readonly tools?: ReadonlyArray<{
      readonly qualifiedName: string
      readonly description?: string | undefined
    }> | undefined
  }> | undefined
  readonly mcpProxyAvailable?: boolean | undefined
  readonly extraContext?: string | null | undefined
  readonly maxBytes?: number | undefined
}

/**
 * Combines base pinned context with additional turn-scoped pinned context (e.g.
 * Project Coordinator status preamble) while strictly preserving the 24 KiB UTF-8 budget.
 */
export const appendExtraPinnedContext = (
  base: string,
  extra: string | null | undefined,
  maxBytes = MAX_PINNED_CONTEXT_BYTES
): string => {
  const cleanBase = base.trim()
  const cleanExtra = (extra ?? "").trim()
  if (cleanExtra.length === 0) return cleanBase
  const combined = cleanBase.length > 0 ? `${cleanBase}\n\n${cleanExtra}` : cleanExtra
  if (Buffer.byteLength(combined, "utf8") <= maxBytes) return combined
  const suffix = "\n… [pinned context truncated to fit 24 KiB budget]"
  const bodyBudget = Math.max(0, maxBytes - Buffer.byteLength(suffix, "utf8"))
  return `${sliceUtf8Bytes(combined, bodyBudget)}${suffix}`
}

/**
 * Formats non-evictable project context for `MWW_PINNED` (`#10` / `openagents#14171` / `#14172`).
 * Priority order ensures Goal, Project Memory, Active Verified Memory Facts / Conflicts, and
 * Coordinator context are preserved ahead of lower-priority sections when bounding to
 * `MAX_PINNED_CONTEXT_BYTES` (24 KiB).
 */
export const formatPinnedProjectContext = (input: PinnedProjectContextInput): string => {
  const limit = input.maxBytes ?? MAX_PINNED_CONTEXT_BYTES
  const beforeMemory: Array<string> = []
  const afterMemory: Array<string> = []

  const goal = (input.goal ?? "").trim()
  if (goal.length > 0) {
    beforeMemory.push(`## Project Goal\n${goal}`)
  }
  const memoryDoc = (input.memoryDoc ?? "").trim()
  if (memoryDoc.length > 0) {
    beforeMemory.push(`## Project Memory (MEMORY.md)\n${memoryDoc}`)
  }
  const extraContext = (input.extraContext ?? "").trim()
  if (extraContext.length > 0) {
    beforeMemory.push(extraContext)
  }
  const instructions = (input.instructions ?? "").trim()
  if (instructions.length > 0) {
    afterMemory.push(`## Project Instructions\n${instructions}`)
  }
  if (input.libraryItems && input.libraryItems.length > 0) {
    const libSummary = input.libraryItems
      .slice(0, 12)
      .map((item) => `- [${item.folder}] ${item.title}: ${item.summary}`)
      .join("\n")
    afterMemory.push(`## Shared Project Library\n${libSummary}`)
  }
  if (input.liveConnectors && input.liveConnectors.length > 0) {
    // Progressive disclosure (#19 / #21): list ONLY compact namespace slugs & tool counts
    // instead of dumping dozens of tool names/schemas into MWW_PINNED.
    const connectorLines = input.liveConnectors.map((c) => {
      const count = c.tools?.length ?? 0
      const countText = count > 0 ? `, ${count} tool${count === 1 ? "" : "s"}` : ""
      return `- ${c.name} (${c.category}, namespace \`${c.id}\`${countText})`
    })
    const proxyNote =
      input.mcpProxyAvailable === true
        ? "\nDiscover/call project tools progressively via `oa-mcp search --namespace <ns>`, `oa-mcp describe <path>`, `oa-mcp call <path> '<json>'`, or `oa-mcp execute '<js>'` (credentials stay isolated in the control plane)."
        : ""
    afterMemory.push(
      `## Connected Project Tools (Live MCP)\n${connectorLines.join("\n")}${proxyNote}`
    )
  }

  const header = `[Project Workspace Context — ${input.projectName}]\n`
  const sections: Array<string> = [...beforeMemory]

  if (input.memory !== undefined) {
    const otherText = [...beforeMemory, ...afterMemory].join("\n\n")
    const otherBytes = Buffer.byteLength(header, "utf8") + Buffer.byteLength(otherText, "utf8") + 4
    const freeBytes = Math.max(0, limit - otherBytes)
    const defaultMemBudget = Math.min(limit, Math.max(Math.min(limit, 8_192), freeBytes))
    const memBudget =
      input.memory.maxBytes !== undefined
        ? Math.min(limit, input.memory.maxBytes)
        : defaultMemBudget
    const memBlock = formatPinnedMemoryContext({
      ...input.memory,
      maxBytes: memBudget
    })
    if (memBlock.length > 0) {
      sections.push(memBlock)
    }
  }

  sections.push(...afterMemory)
  if (sections.length === 0) return ""
  const full = `${header}${sections.join("\n\n")}`
  if (Buffer.byteLength(full, "utf8") <= limit) return full
  const suffix = "\n… [pinned context truncated to fit 24 KiB budget]"
  const bodyBudget = Math.max(0, limit - Buffer.byteLength(suffix, "utf8"))
  return `${sliceUtf8Bytes(full, bodyBudget)}${suffix}`
}

export const encodePinnedLine = (pinned: string): string =>
  `${JSON.stringify({ pinned })}\n`

export const encodeStopLine = (): string => "{\"stop\":true}\n"

export const encodeInterruptLine = (resubmit = false): string =>
  resubmit ? "{\"interrupt\":true,\"resubmit\":true}\n" : "{\"interrupt\":true}\n"
