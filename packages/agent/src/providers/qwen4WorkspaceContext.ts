// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14357)
import crypto from "node:crypto"

export const MAX_QWEN4_WORKSPACE_CONTEXT_BYTES = 64 * 1024

export interface Qwen4WorkspaceContextSnippet {
  readonly path: string
  readonly action: "read" | "edit" | "write"
  readonly content: string
  readonly updatedAtMs?: number | undefined
}

/**
 * Validates that a resolved Psionic Qwen4 server URL targets loopback (`127.0.0.1` or `localhost`)
 * over plain HTTP and normalizes it into `/v1/chat/completions`.
 */
export const resolvePsionicQwen4ChatCompletionsUrl = (rawBaseUrl: string): string => {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, "")
  if (trimmed.length === 0) {
    throw new Error("Psionic Qwen4 provider requires a non-empty loopback base URL.")
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid Psionic Qwen4 loopback base URL: ${rawBaseUrl}`)
  }
  if (parsed.protocol !== "http:") {
    throw new Error(
      `Psionic Qwen4 provider only allows http:// loopback URLs (got ${parsed.protocol}).`
    )
  }
  const hostname = parsed.hostname.toLowerCase()
  if (hostname !== "127.0.0.1" && hostname !== "localhost") {
    throw new Error(
      `Psionic Qwen4 provider only allows loopback hosts (127.0.0.1 or localhost), got "${parsed.hostname}".`
    )
  }
  const pathClean = parsed.pathname.replace(/\/+$/, "")
  if (pathClean.endsWith("/chat/completions")) {
    return `${parsed.origin}${pathClean}`
  }
  if (pathClean.endsWith("/v1")) {
    return `${parsed.origin}${pathClean}/chat/completions`
  }
  if (pathClean.length === 0) {
    return `${parsed.origin}/v1/chat/completions`
  }
  return `${parsed.origin}${pathClean}/chat/completions`
}

/**
 * Validates that a resolved Psionic Qwen4 server URL targets loopback (`127.0.0.1` or `localhost`)
 * over plain HTTP and normalizes it into `/v1/workspace-context`.
 */
export const resolvePsionicQwen4WorkspaceContextUrl = (rawBaseUrl: string): string => {
  const chatUrl = resolvePsionicQwen4ChatCompletionsUrl(rawBaseUrl)
  const parsed = new URL(chatUrl)
  const stripped = parsed.pathname
    .replace(/\/v1\/chat\/completions$/, "")
    .replace(/\/chat\/completions$/, "")
    .replace(/\/+$/, "")
  return `${parsed.origin}${stripped}/v1/workspace-context`
}

export const resolvePsionicQwen4PrefixPrewarmUrl = (rawBaseUrl: string): string => {
  const chatUrl = resolvePsionicQwen4ChatCompletionsUrl(rawBaseUrl)
  const parsed = new URL(chatUrl)
  const stripped = parsed.pathname
    .replace(/\/v1\/chat\/completions$/, "")
    .replace(/\/chat\/completions$/, "")
    .replace(/\/+$/, "")
  return `${parsed.origin}${stripped}/v1/prefix-prewarm`
}

const READ_LINE_GUTTER_RE = /^\s*\d+\s*[|:\t]\s?/

const stripReadOutputDecorations = (rawText: string): string => {
  if (!rawText) return ""
  const withoutReminders = rawText
    .replace(/\[Psionic Read Window:[^\]]*\]/g, "")
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "")
    .trim()
  if (!withoutReminders) return ""
  const lines = withoutReminders.split(/\r?\n/)
  let gutterMatches = 0
  const checkCount = Math.min(lines.length, 8)
  for (let i = 0; i < checkCount; i++) {
    if (READ_LINE_GUTTER_RE.test(lines[i]!)) {
      gutterMatches += 1
    }
  }
  const stripGutter = checkCount > 0 && gutterMatches >= Math.ceil(checkCount * 0.6)
  return (stripGutter ? lines.map((line) => line.replace(READ_LINE_GUTTER_RE, "")) : lines)
    .join("\n")
    .trim()
}

export const utf8SliceToMaxBytes = (text: string, maxBytes: number): string => {
  if (maxBytes <= 0 || text.length === 0) return ""
  const buf = Buffer.from(text, "utf8")
  if (buf.length <= maxBytes) return text
  let end = maxBytes
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1
  }
  return buf.subarray(0, end).toString("utf8")
}

/**
 * Packs active workspace `read` / `edit` / `write` file snippets into a UTF-8 JSON payload
 * strictly `<= MAX_QWEN4_WORKSPACE_CONTEXT_BYTES` (`64 KiB`) for `psionic-qwen4-serve`'s
 * `O(1)` 3/4-gram hash drafter (`#14357`).
 */
export const buildPsionicQwen4WorkspaceContextPayload = (
  snippets: ReadonlyArray<Qwen4WorkspaceContextSnippet>,
  maxBytes: number = MAX_QWEN4_WORKSPACE_CONTEXT_BYTES
): string | null => {
  const hardCap = Math.max(256, Math.min(MAX_QWEN4_WORKSPACE_CONTEXT_BYTES, Math.floor(maxBytes)))
  if (snippets.length === 0) return null

  const sorted = [...snippets]
    .filter((s) => s.path.trim().length > 0 && s.content.trim().length > 0)
    .sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0))
  if (sorted.length === 0) return null

  const seenPaths = new Set<string>()
  const deduped: Array<Qwen4WorkspaceContextSnippet> = []
  for (const item of sorted) {
    const cleanPath = item.path.trim()
    if (seenPaths.has(cleanPath)) continue
    seenPaths.add(cleanPath)
    deduped.push({
      path: cleanPath,
      action: item.action,
      content: item.action === "read" ? stripReadOutputDecorations(item.content) : item.content.trim(),
      ...(item.updatedAtMs !== undefined ? { updatedAtMs: item.updatedAtMs } : {})
    })
    if (deduped.length >= 12) break
  }

  const perFileCapBytes = Math.min(24 * 1024, Math.max(512, hardCap - 128))
  const packedFiles: Array<{ readonly path: string; readonly action: string; readonly content: string }> = []
  let currentJson = JSON.stringify({ files: packedFiles })

  for (const entry of deduped) {
    if (!entry.content) continue
    const curBytes = Buffer.byteLength(currentJson, "utf8")
    const remainingBudget = hardCap - curBytes - 64
    if (remainingBudget < 64) break

    let candidateContent = utf8SliceToMaxBytes(
      entry.content,
      Math.min(perFileCapBytes, Math.max(64, remainingBudget))
    )
    while (candidateContent.length > 0) {
      const nextFiles = [
        ...packedFiles,
        { path: entry.path, action: entry.action, content: candidateContent }
      ]
      const nextJson = JSON.stringify({ files: nextFiles })
      const nextBytes = Buffer.byteLength(nextJson, "utf8")
      if (nextBytes <= hardCap) {
        packedFiles.push({ path: entry.path, action: entry.action, content: candidateContent })
        currentJson = nextJson
        break
      }
      const excess = nextBytes - hardCap
      const curContentBytes = Buffer.byteLength(candidateContent, "utf8")
      const nextTargetBytes = curContentBytes - Math.max(excess + 16, 64)
      if (nextTargetBytes < 32) break
      candidateContent = utf8SliceToMaxBytes(candidateContent, nextTargetBytes)
    }
  }

  if (packedFiles.length === 0) return null
  return Buffer.byteLength(currentJson, "utf8") <= hardCap ? currentJson : null
}

export interface Qwen4WorkspaceContextPushResult {
  readonly sent: boolean
  readonly status?: number | undefined
  readonly ingestedFiles?: number | undefined
  readonly ingestedTokens?: number | undefined
  readonly totalFiles?: number | undefined
  readonly workspaceTokens?: number | undefined
  readonly sessionTokens?: number | undefined
}

const normalizeWorkspaceContextStringInput = (raw: string): string | null => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>
        if (Buffer.byteLength(trimmed, "utf8") <= MAX_QWEN4_WORKSPACE_CONTEXT_BYTES) {
          return trimmed
        }
        if (Array.isArray(rec["files"])) {
          const repacked: Array<Qwen4WorkspaceContextSnippet> = []
          for (const el of rec["files"]) {
            if (typeof el === "object" && el !== null && !Array.isArray(el)) {
              const er = el as Record<string, unknown>
              const p = typeof er["path"] === "string" ? er["path"] : "workspace.ts"
              const c = typeof er["content"] === "string" ? er["content"] : ""
              const a =
                er["action"] === "edit" || er["action"] === "write" ? er["action"] : "read"
              if (c.trim().length > 0) {
                repacked.push({ path: p, action: a, content: c })
              }
            }
          }
          return buildPsionicQwen4WorkspaceContextPayload(repacked)
        }
      }
    } catch {
      // Treat non-JSON text below as a raw source snippet.
    }
  }
  return buildPsionicQwen4WorkspaceContextPayload([
    { path: "workspace-snippet.ts", action: "read", content: trimmed }
  ])
}

/**
 * Non-blockingly forwards active workspace file snippets (`<= 64 KB`) to
 * `POST http://127.0.0.1:<port>/v1/workspace-context`, silently ignoring `404` or timeouts
 * on older `psionic-qwen4-serve` binaries (`#14357`).
 */
export const forwardPsionicQwen4WorkspaceContext = async (
  rawBaseUrl: string,
  snippetsOrPayload: ReadonlyArray<Qwen4WorkspaceContextSnippet> | string,
  opts?: {
    readonly fetchImpl?: typeof fetch | undefined
    readonly timeoutMs?: number | undefined
  }
): Promise<Qwen4WorkspaceContextPushResult> => {
  let targetUrl: string
  try {
    targetUrl = resolvePsionicQwen4WorkspaceContextUrl(rawBaseUrl)
  } catch {
    return { sent: false }
  }
  const body =
    typeof snippetsOrPayload === "string"
      ? normalizeWorkspaceContextStringInput(snippetsOrPayload)
      : buildPsionicQwen4WorkspaceContextPayload(snippetsOrPayload)
  if (!body || body.length === 0) {
    return { sent: false }
  }
  const fetchFn = opts?.fetchImpl ?? globalThis.fetch
  const timeoutMs = Math.max(50, Math.min(2_500, Math.floor(opts?.timeoutMs ?? 400)))
  try {
    const resp = await fetchFn(targetUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-openagents-client": "opencode-v2-effect"
      },
      body,
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (resp.status === 404 || resp.status === 405 || resp.status === 501) {
      await resp.body?.cancel().catch(() => undefined)
      return { sent: false, status: resp.status }
    }
    let parsedMeta: Partial<Qwen4WorkspaceContextPushResult> = {}
    if (resp.ok) {
      try {
        const rawJson = (await resp.json()) as unknown
        if (typeof rawJson === "object" && rawJson !== null && !Array.isArray(rawJson)) {
          const rec = rawJson as Record<string, unknown>
          const num = (k: string): number | undefined =>
            typeof rec[k] === "number" && Number.isFinite(rec[k]) ? Math.round(rec[k] as number) : undefined
          const ingestedFiles = num("ingested_files")
          const ingestedTokens = num("ingested_tokens")
          const totalFiles = num("total_files")
          const workspaceTokens = num("workspace_tokens")
          const sessionTokens = num("session_tokens")
          parsedMeta = {
            ...(ingestedFiles !== undefined ? { ingestedFiles } : {}),
            ...(ingestedTokens !== undefined ? { ingestedTokens } : {}),
            ...(totalFiles !== undefined ? { totalFiles } : {}),
            ...(workspaceTokens !== undefined ? { workspaceTokens } : {}),
            ...(sessionTokens !== undefined ? { sessionTokens } : {})
          }
        }
      } catch {
        // Ignore non-JSON ack bodies.
      }
    } else {
      await resp.body?.cancel().catch(() => undefined)
    }
    return { sent: resp.ok, status: resp.status, ...parsedMeta }
  } catch {
    return { sent: false }
  }
}

export const pushQwen4WorkspaceContext = forwardPsionicQwen4WorkspaceContext

export const extractQwen4ToolWorkspaceSnippet = (event: {
  readonly tool?: unknown
  readonly input?: unknown
  readonly result?: unknown
}): Qwen4WorkspaceContextSnippet | null => {
  const toolName = String(event.tool ?? "").trim().toLowerCase()
  if (
    toolName !== "read" &&
    toolName !== "edit" &&
    toolName !== "multi_edit" &&
    toolName !== "multiedit" &&
    toolName !== "write"
  ) {
    return null
  }
  const inp =
    typeof event.input === "object" && event.input !== null && !Array.isArray(event.input)
      ? (event.input as Record<string, unknown>)
      : {}
  const rawPath =
    typeof inp["path"] === "string"
      ? inp["path"]
      : typeof inp["filePath"] === "string"
        ? inp["filePath"]
        : typeof inp["file_path"] === "string"
          ? inp["file_path"]
          : ""
  const cleanPath = rawPath.trim()
  if (!cleanPath) return null

  let snippetContent = ""
  let action: "read" | "edit" | "write" = "read"
  if (toolName === "read") {
    action = "read"
    const resRec =
      typeof event.result === "object" && event.result !== null
        ? (event.result as Record<string, unknown>)
        : {}
    if (typeof resRec["content"] === "string") {
      snippetContent = resRec["content"]
    } else if (Array.isArray(resRec["content"])) {
      const chunks: Array<string> = []
      for (const part of resRec["content"]) {
        if (typeof part === "object" && part !== null && !Array.isArray(part)) {
          const p = part as Record<string, unknown>
          if (p["type"] === "text" && typeof p["text"] === "string") {
            chunks.push(p["text"])
          }
        }
      }
      snippetContent = chunks.join("\n")
    } else if (typeof resRec["output"] === "string") {
      snippetContent = resRec["output"]
    }
  } else if (toolName === "write") {
    action = "write"
    snippetContent = typeof inp["content"] === "string" ? inp["content"] : ""
  } else {
    action = "edit"
    const parts: Array<string> = []
    for (const k of ["newString", "new_string", "replacement", "Replacement"]) {
      if (typeof inp[k] === "string" && (inp[k] as string).trim().length > 0) {
        parts.push(inp[k] as string)
      }
    }
    if (Array.isArray(inp["edits"])) {
      for (const ed of inp["edits"]) {
        if (typeof ed === "object" && ed !== null && !Array.isArray(ed)) {
          const edRec = ed as Record<string, unknown>
          const repl =
            edRec["newString"] ?? edRec["new_string"] ?? edRec["replacement"] ?? edRec["Replacement"]
          if (typeof repl === "string" && repl.trim().length > 0) {
            parts.push(repl)
          }
        }
      }
    }
    snippetContent = parts.join("\n")
  }

  if (!snippetContent.trim()) return null
  return {
    path: cleanPath,
    action,
    content: utf8SliceToMaxBytes(snippetContent, 24 * 1024),
    updatedAtMs: Date.now()
  }
}

export const createQwen4WorkspaceContextTracker = (opts?: {
  readonly fetchImpl?: typeof fetch | undefined
}) => {
  const snippetsBySession = new Map<string, Array<Qwen4WorkspaceContextSnippet>>()
  const lastDigestByTarget = new Map<string, string>()
  const unsupportedTargets = new Set<string>()

  return {
    recordToolCompletion(sessionID: string, event: {
      readonly tool?: unknown
      readonly input?: unknown
      readonly result?: unknown
    }): boolean {
      if (!sessionID) return false
      const snippet = extractQwen4ToolWorkspaceSnippet(event)
      if (!snippet) return false
      const existing = snippetsBySession.get(sessionID) ?? []
      const filtered = existing.filter((s) => s.path !== snippet.path)
      filtered.unshift(snippet)
      if (filtered.length > 12) filtered.length = 12
      snippetsBySession.set(sessionID, filtered)
      return true
    },
    schedulePush(rawBaseUrl: string, sessionID: string): void {
      if (!sessionID) return
      const snippets = snippetsBySession.get(sessionID)
      if (!snippets || snippets.length === 0) return
      let targetCtxUrl: string
      try {
        targetCtxUrl = resolvePsionicQwen4WorkspaceContextUrl(rawBaseUrl)
      } catch {
        return
      }
      if (unsupportedTargets.has(targetCtxUrl)) return
      const payload = buildPsionicQwen4WorkspaceContextPayload(snippets)
      if (!payload) return
      const digest = crypto.createHash("sha256").update(payload).digest("hex").slice(0, 16)
      const key = `${sessionID}::${targetCtxUrl}`
      if (lastDigestByTarget.get(key) === digest) return
      lastDigestByTarget.set(key, digest)
      void forwardPsionicQwen4WorkspaceContext(rawBaseUrl, payload, {
        fetchImpl: opts?.fetchImpl
      })
        .then((res) => {
          if (res.status === 404 || res.status === 405 || res.status === 501) {
            unsupportedTargets.add(targetCtxUrl)
          }
        })
        .catch(() => undefined)
    }
  }
}

const extractRawSessionMessageText = (msg: unknown): string => {
  if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return ""
  const rec = msg as Record<string, unknown>
  if (typeof rec["text"] === "string") return rec["text"]
  const content = rec["content"]
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part
        if (typeof part === "object" && part !== null && !Array.isArray(part)) {
          const p = part as Record<string, unknown>
          return typeof p["text"] === "string" ? p["text"] : ""
        }
        return ""
      })
      .join("\n")
  }
  return ""
}

export const deriveLocalPsionicSessionTitle = (messages: ReadonlyArray<unknown>): string => {
  const combined = messages.map(extractRawSessionMessageText).filter(Boolean).join("\n").trim()
  if (combined.length === 0) return "Local Chat"
  if (/\bCurrent title:\s*\S/i.test(combined)) {
    return ""
  }
  const msgMatch = /<message>\s*([\s\S]*?)\s*<\/message>/i.exec(combined)
  const origMatch = /Original request:\s*([\s\S]*?)(?:\n\s*\nRecent conversation:|$)/i.exec(combined)
  const rawPrompt = (msgMatch?.[1] ?? origMatch?.[1] ?? combined)
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, " ")
    .replace(/<context_delta[\s\S]*?<\/context_delta>/gi, " ")
    .trim()
  const firstLine =
    rawPrompt
      .split(/\r?\n/)
      .map((line) => line.replace(/^[#>*\-\s`]+/, "").replace(/\s+/g, " ").trim())
      .find((line) => line.length > 0) ?? ""
  if (firstLine.length === 0) return "Local Chat"
  if (firstLine.length <= 60) return firstLine
  return `${firstLine.slice(0, 57).trimEnd()}...`
}
