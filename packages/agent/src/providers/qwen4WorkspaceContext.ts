// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14357)
import crypto from "node:crypto"
import { classifyInferenceBaseUrl } from "@openagentsinc/shared/agent-q-routing.ts"

export const MAX_QWEN4_WORKSPACE_CONTEXT_BYTES = 64 * 1024

export interface Qwen4WorkspaceContextSnippet {
  readonly path: string
  readonly action: "read" | "edit" | "write"
  readonly content: string
  readonly updatedAtMs?: number | undefined
}

export interface ResolvePsionicQwen4EndpointOptions {
  /** Allows verified Tailscale direct (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`) and Tailscale HTTPS (`https://*.ts.net`) targets (#14389). Defaults to `false` (loopback-only). */
  readonly allowRemote?: boolean | undefined
  /** Additionally allows pinned public HTTPS cloud GPU endpoints (`direct_https_pinned`, #14410). Requires `allowRemote: true`. */
  readonly allowPinnedHttps?: boolean | undefined
  /** Additionally allows virtual E2EE tunnel origins (`https://<sid>.oa-tunnel.invalid`, #14410). Requires `allowRemote: true`. */
  readonly allowE2eeTunnel?: boolean | undefined
}

export interface ResolvedPsionicQwen4Endpoint {
  readonly targetClass:
    | "loopback"
    | "tailnet_direct"
    | "tailnet_https"
    | "e2ee_tunnel"
    | "direct_https_pinned"
  readonly origin: string
  readonly chatCompletionsUrl: string
  readonly prefixPrewarmUrl: string
  readonly workspaceContextUrl: string
  readonly cancelUrl: string
  readonly propsUrl: string
  readonly isRemote: boolean
}

/**
 * Policy-checked Psionic Qwen4 endpoint resolver mirroring `runtime/agent/q_split_routing.coax`.
 *
 * - Default (`allowRemote: false`): strictly loopback (`http://127.0.0.1:<p>` or `http://localhost:<p>`).
 * - Split inference (`allowRemote: true`): additionally admits verified Tailscale direct CGNAT
 *   (`http://100.64.0.0/10:<p>` / `http://[fd7a:115c:a1e0::/48]:<p>`) and Tailscale MagicDNS HTTPS
 *   (`https://<node>.<tailnet>.ts.net[:<p>]`).
 * - Always rejects userinfo credentials, link-local (`169.254.0.0/16`, `fe80::/10`), `0.0.0.0`,
 *   RFC1918 LAN, public plaintext HTTP, and malformed URLs.
 */
export const resolvePsionicQwen4Endpoint = (
  rawBaseUrl: string,
  opts?: ResolvePsionicQwen4EndpointOptions
): ResolvedPsionicQwen4Endpoint => {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, "")
  if (trimmed.length === 0) {
    throw new Error("Psionic Qwen4 provider requires a non-empty base URL.")
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid Psionic Qwen4 base URL: ${rawBaseUrl}`)
  }
  const targetClass = classifyInferenceBaseUrl(trimmed, {
    allowPinnedHttps: opts?.allowRemote === true && opts?.allowPinnedHttps === true,
    allowE2eeTunnel: opts?.allowRemote === true && opts?.allowE2eeTunnel === true
  })
  if (targetClass === "deny") {
    const hostname = parsed.hostname.toLowerCase()
    if ((hostname === "127.0.0.1" || hostname === "localhost") && parsed.protocol !== "http:") {
      throw new Error(
        `Psionic Qwen4 provider only allows http:// loopback URLs (got ${parsed.protocol}).`
      )
    }
    throw new Error(
      `Psionic Qwen4 provider refused disallowed endpoint "${parsed.protocol}//${parsed.hostname}" (only http:// loopback or verified Tailscale endpoints are permitted).`
    )
  }
  if (targetClass !== "loopback" && opts?.allowRemote !== true) {
    throw new Error(
      `Psionic Qwen4 provider only allows loopback hosts (127.0.0.1 or localhost), got "${parsed.hostname}".`
    )
  }
  const pathClean = parsed.pathname.replace(/\/+$/, "")
  let chatCompletionsUrl: string
  if (pathClean.endsWith("/chat/completions")) {
    chatCompletionsUrl = `${parsed.origin}${pathClean}`
  } else if (pathClean.endsWith("/v1")) {
    chatCompletionsUrl = `${parsed.origin}${pathClean}/chat/completions`
  } else if (pathClean.length === 0) {
    chatCompletionsUrl = `${parsed.origin}/v1/chat/completions`
  } else {
    chatCompletionsUrl = `${parsed.origin}${pathClean}/chat/completions`
  }
  const stripped = new URL(chatCompletionsUrl).pathname
    .replace(/\/v1\/chat\/completions$/, "")
    .replace(/\/chat\/completions$/, "")
    .replace(/\/+$/, "")
  const basePrefix = `${parsed.origin}${stripped}`
  return {
    targetClass,
    origin: parsed.origin,
    chatCompletionsUrl,
    prefixPrewarmUrl: `${basePrefix}/v1/prefix-prewarm`,
    workspaceContextUrl: `${basePrefix}/v1/workspace-context`,
    cancelUrl: targetClass === "loopback" ? `${basePrefix}/v1/cancel` : `${basePrefix}/v1/infer/cancel`,
    propsUrl: targetClass === "loopback" ? `${basePrefix}/props` : `${basePrefix}/v1/infer/props`,
    isRemote: targetClass !== "loopback"
  }
}

/**
 * Validates a Psionic Qwen4 server URL (loopback by default, or verified Tailscale when
 * `opts.allowRemote === true`) and normalizes it into `/v1/chat/completions`.
 */
export const resolvePsionicQwen4ChatCompletionsUrl = (
  rawBaseUrl: string,
  opts?: ResolvePsionicQwen4EndpointOptions
): string => resolvePsionicQwen4Endpoint(rawBaseUrl, opts).chatCompletionsUrl

/**
 * Validates a Psionic Qwen4 server URL and normalizes it into `/v1/workspace-context`.
 */
export const resolvePsionicQwen4WorkspaceContextUrl = (
  rawBaseUrl: string,
  opts?: ResolvePsionicQwen4EndpointOptions
): string => resolvePsionicQwen4Endpoint(rawBaseUrl, opts).workspaceContextUrl

export const resolvePsionicQwen4PrefixPrewarmUrl = (
  rawBaseUrl: string,
  opts?: ResolvePsionicQwen4EndpointOptions
): string => resolvePsionicQwen4Endpoint(rawBaseUrl, opts).prefixPrewarmUrl

const READ_LINE_GUTTER_RE = /^\s*\d+(?:#[0-9a-z]{2})?\s*[|:\t]\s?/i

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

export interface PsionicSpecContextSnippetItem {
  readonly path: string
  readonly content: string
}

export interface NormalizedOpenAiPrediction {
  readonly type: "content"
  readonly content: string | ReadonlyArray<{ readonly type: "text"; readonly text: string }>
}

/**
 * Normalizes an OpenAI Predicted Outputs `prediction` parameter (`psionic#1260` RC-10F),
 * accepting bare strings, `{ type: "content", content: "..." }`, or content-part arrays
 * `{ type: "content", content: [{ type: "text", text: "..." }] }`.
 */
export const normalizeOpenAiPredictionField = (
  raw: unknown
): NormalizedOpenAiPrediction | undefined => {
  if (typeof raw === "string") {
    return raw.length > 0 ? { type: "content", content: utf8SliceToMaxBytes(raw, 48 * 1024) } : undefined
  }
  if (Array.isArray(raw)) {
    const parts: Array<{ readonly type: "text"; readonly text: string }> = []
    let usedBytes = 0
    for (const item of raw) {
      if (usedBytes >= 48 * 1024) break
      if (typeof item === "string" && item.length > 0) {
        const sliced = utf8SliceToMaxBytes(item, 48 * 1024 - usedBytes)
        if (sliced.length > 0) {
          parts.push({ type: "text", text: sliced })
          usedBytes += Buffer.byteLength(sliced, "utf8")
        }
      } else if (typeof item === "object" && item !== null && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>
        const txt = typeof rec["text"] === "string" ? rec["text"] : typeof rec["input_text"] === "string" ? rec["input_text"] : ""
        if (txt.length > 0) {
          const sliced = utf8SliceToMaxBytes(txt, 48 * 1024 - usedBytes)
          if (sliced.length > 0) {
            parts.push({ type: "text", text: sliced })
            usedBytes += Buffer.byteLength(sliced, "utf8")
          }
        }
      }
    }
    return parts.length > 0 ? { type: "content", content: parts } : undefined
  }
  if (typeof raw === "object" && raw !== null) {
    const rec = raw as Record<string, unknown>
    if ("content" in rec) {
      return normalizeOpenAiPredictionField(rec["content"])
    }
  }
  return undefined
}

/**
 * Packs active workspace `read` / `edit` / `write` snippets into bounded `{ path, content }`
 * items (`<= 48 KiB`, `0` prompt token overhead) for `psionic-inkling-serve` `spec_context_snippets` (`psionic#1260`).
 */
export const buildPsionicSpecContextSnippets = (
  snippets: ReadonlyArray<Qwen4WorkspaceContextSnippet>,
  maxBytes: number = 48 * 1024
): ReadonlyArray<PsionicSpecContextSnippetItem> => {
  const hardCap = Math.max(256, Math.min(MAX_QWEN4_WORKSPACE_CONTEXT_BYTES, Math.floor(maxBytes)))
  if (snippets.length === 0) return []
  const sorted = [...snippets]
    .filter((s) => s.path.trim().length > 0 && s.content.trim().length > 0)
    .sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0))
  const seen = new Set<string>()
  const out: Array<PsionicSpecContextSnippetItem> = []
  let usedBytes = 0
  for (const item of sorted) {
    const cleanPath = item.path.trim()
    if (seen.has(cleanPath)) continue
    seen.add(cleanPath)
    const cleaned = item.action === "read" ? stripReadOutputDecorations(item.content) : item.content.trim()
    if (!cleaned) continue
    const rem = hardCap - usedBytes - Buffer.byteLength(cleanPath, "utf8") - 32
    if (rem < 64) break
    const sliced = utf8SliceToMaxBytes(cleaned, Math.min(20 * 1024, rem))
    if (!sliced) continue
    out.push({ path: cleanPath, content: sliced })
    usedBytes += Buffer.byteLength(cleanPath, "utf8") + Buffer.byteLength(sliced, "utf8") + 32
    if (out.length >= 8) break
  }
  return out
}

export interface PsionicCoaxSymbolsPayload {
  readonly structs?: Readonly<Record<string, ReadonlyArray<string>>> | undefined
  readonly enums?: Readonly<Record<string, ReadonlyArray<string>>> | undefined
  readonly modules?: Readonly<Record<string, ReadonlyArray<string>>> | undefined
}

const MAX_PSIONIC_COAX_NS = 16
const MAX_PSIONIC_COAX_MEMBERS = 16

const isCoaxSnippetPath = (filePath: string): boolean => filePath.trim().toLowerCase().endsWith(".coax")

const stripCoaxComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, "")

/**
 * Extracts bounded request-scoped `coax_symbols` (`structs`, `enums`, `#load ... as alias` `modules`)
 * from active `.coax` workspace snippets (`0` prompt token overhead, `--zdr`-safe) for
 * `psionic-qwen4-serve` Tier-3 Coax Code Mode (`OpenAgentsInc/psionic#1262`).
 */
export const buildPsionicCoaxSymbols = (
  snippets: ReadonlyArray<Qwen4WorkspaceContextSnippet>
): PsionicCoaxSymbolsPayload | undefined => {
  const coaxSnippets = snippets.filter(
    (s) => isCoaxSnippetPath(s.path) && s.content.trim().length > 0
  )
  if (coaxSnippets.length === 0) return undefined

  const structs: Record<string, Array<string>> = {}
  const enums: Record<string, Array<string>> = {}
  const modules: Record<string, Array<string>> = {}
  const exportsByBasename = new Map<string, Array<string>>()
  const aliasToBasename = new Map<string, string>()

  const countNs = (): number =>
    Object.keys(structs).length + Object.keys(enums).length + Object.keys(modules).length

  for (const snippet of coaxSnippets) {
    const clean = stripCoaxComments(
      snippet.action === "read" ? stripReadOutputDecorations(snippet.content) : snippet.content
    )
    const baseName = snippet.path.trim().replace(/\\/g, "/").split("/").pop() ?? ""

    // Harvest `#export a, b, c;` for module files
    const expNames: Array<string> = []
    for (const m of clean.matchAll(/#export\s+([A-Za-z_][A-Za-z0-9_,\s]*);/g)) {
      const rawList = m[1] ?? ""
      for (const tok of rawList.split(",")) {
        const name = tok.trim()
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !expNames.includes(name)) {
          expNames.push(name)
          if (expNames.length >= MAX_PSIONIC_COAX_MEMBERS) break
        }
      }
    }
    if (baseName.length > 0 && expNames.length > 0) {
      exportsByBasename.set(baseName, expNames)
    }

    // Harvest `#load ".../foo.coax" as alias;`
    for (const m of clean.matchAll(/#load\s+"([^"]+)"\s+as\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/g)) {
      const targetBase = (m[1] ?? "").replace(/\\/g, "/").split("/").pop() ?? ""
      const alias = m[2] ?? ""
      if (targetBase.length > 0 && alias.length > 0) {
        aliasToBasename.set(alias, targetBase)
      }
    }

    // Harvest `Name :: struct ... { field: Type; ... }`
    for (const m of clean.matchAll(
      /\b([A-Za-z_][A-Za-z0-9_]*)\s*::\s*struct\b[^{]*\{([^{}]*)\}/g
    )) {
      const name = m[1] ?? ""
      const body = m[2] ?? ""
      if (!name || structs[name] || countNs() >= MAX_PSIONIC_COAX_NS) continue
      const fields: Array<string> = []
      for (const stmt of body.split(";")) {
        const f = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:/.exec(stmt)
        const fn = f?.[1] ?? ""
        if (fn && fn !== "else" && !fields.includes(fn)) {
          fields.push(fn)
          if (fields.length >= MAX_PSIONIC_COAX_MEMBERS) break
        }
      }
      if (fields.length > 0) structs[name] = fields
    }

    // Harvest `Name :: enum T { m1; m2 = 1; }`
    for (const m of clean.matchAll(
      /\b([A-Za-z_][A-Za-z0-9_]*)\s*::\s*enum\b[^{]*\{([^{}]*)\}/g
    )) {
      const name = m[1] ?? ""
      const body = m[2] ?? ""
      if (!name || enums[name] || countNs() >= MAX_PSIONIC_COAX_NS) continue
      const members: Array<string> = []
      for (const stmt of body.split(";")) {
        const e = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:=|$)/.exec(stmt)
        const mn = e?.[1] ?? ""
        if (mn && !members.includes(mn)) {
          members.push(mn)
          if (members.length >= MAX_PSIONIC_COAX_MEMBERS) break
        }
      }
      if (members.length > 0) enums[name] = members
    }
  }

  for (const [alias, targetBase] of aliasToBasename.entries()) {
    if (modules[alias] || countNs() >= MAX_PSIONIC_COAX_NS) continue
    const exps = exportsByBasename.get(targetBase)
    if (exps && exps.length > 0) {
      modules[alias] = exps.slice(0, MAX_PSIONIC_COAX_MEMBERS)
    }
  }

  const hasStructs = Object.keys(structs).length > 0
  const hasEnums = Object.keys(enums).length > 0
  const hasModules = Object.keys(modules).length > 0
  if (!hasStructs && !hasEnums && !hasModules) return undefined

  return {
    ...(hasStructs ? { structs } : {}),
    ...(hasEnums ? { enums } : {}),
    ...(hasModules ? { modules } : {})
  }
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
    readonly allowRemote?: boolean | undefined
    readonly allowPinnedHttps?: boolean | undefined
    readonly allowE2eeTunnel?: boolean | undefined
    readonly extraHeaders?: Readonly<Record<string, string>> | undefined
    readonly signRequest?:
      | ((req: {
          readonly method: string
          readonly path: string
          readonly body: string
        }) => { readonly headers: Readonly<Record<string, string>> })
      | undefined
  }
): Promise<Qwen4WorkspaceContextPushResult> => {
  let targetUrl: string
  try {
    targetUrl = resolvePsionicQwen4WorkspaceContextUrl(rawBaseUrl, {
      allowRemote: opts?.allowRemote,
      allowPinnedHttps: opts?.allowPinnedHttps,
      allowE2eeTunnel: opts?.allowE2eeTunnel
    })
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
  const defaultTimeoutMs = opts?.allowRemote === true ? 2_000 : 400
  const timeoutMs = Math.max(50, Math.min(5_000, Math.floor(opts?.timeoutMs ?? defaultTimeoutMs)))
  const signedHeaders = opts?.signRequest
    ? opts.signRequest({
        method: "POST",
        path: new URL(targetUrl).pathname,
        body
      }).headers
    : undefined
  try {
    const resp = await fetchFn(targetUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-openagents-client": "opencode-v2-effect",
        ...(opts?.extraHeaders ?? {}),
        ...(signedHeaders ?? {})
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
  const isRead = toolName === "read" || toolName === "read_file"
  const isWrite = toolName === "write" || toolName === "write_file"
  const isEdit =
    toolName === "edit" ||
    toolName === "edit_file" ||
    toolName === "multi_edit" ||
    toolName === "multiedit"
  if (!isRead && !isWrite && !isEdit) {
    return null
  }
  const inp =
    typeof event.input === "object" && event.input !== null && !Array.isArray(event.input)
      ? (event.input as Record<string, unknown>)
      : {}
  const rawPath =
    typeof inp["path"] === "string"
      ? inp["path"]
      : typeof inp["Path"] === "string"
        ? inp["Path"]
        : typeof inp["filePath"] === "string"
          ? inp["filePath"]
          : typeof inp["file_path"] === "string"
            ? inp["file_path"]
            : ""
  const cleanPath = rawPath.trim()
  if (!cleanPath) return null

  let snippetContent = ""
  let action: "read" | "edit" | "write" = "read"
  if (isRead) {
    action = "read"
    if (typeof event.result === "string") {
      snippetContent = event.result
    } else {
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
    }
  } else if (isWrite) {
    action = "write"
    snippetContent =
      typeof inp["content"] === "string"
        ? inp["content"]
        : typeof inp["Content"] === "string"
          ? inp["Content"]
          : ""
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
    clearSession(sessionID: string): void {
      if (!sessionID) return
      snippetsBySession.delete(sessionID)
      for (const k of [...lastDigestByTarget.keys()]) {
        if (k.startsWith(`${sessionID}::`)) {
          lastDigestByTarget.delete(k)
        }
      }
    },
    getSnippets(sessionID: string): ReadonlyArray<Qwen4WorkspaceContextSnippet> {
      if (!sessionID) return []
      return snippetsBySession.get(sessionID) ?? []
    },
    schedulePush(
      rawBaseUrl: string,
      sessionID: string,
      pushOpts?: {
        readonly fetchImpl?: typeof fetch | undefined
        readonly allowRemote?: boolean | undefined
        readonly allowPinnedHttps?: boolean | undefined
        readonly allowE2eeTunnel?: boolean | undefined
        readonly extraHeaders?: Readonly<Record<string, string>> | undefined
        readonly scrubText?: ((text: string) => string) | undefined
        readonly signRequest?:
          | ((req: {
              readonly method: string
              readonly path: string
              readonly body: string
            }) => { readonly headers: Readonly<Record<string, string>> })
          | undefined
      }
    ): void {
      if (!sessionID) return
      const snippets = snippetsBySession.get(sessionID)
      if (!snippets || snippets.length === 0) return
      let targetCtxUrl: string
      try {
        targetCtxUrl = resolvePsionicQwen4WorkspaceContextUrl(rawBaseUrl, {
          allowRemote: pushOpts?.allowRemote,
          allowPinnedHttps: pushOpts?.allowPinnedHttps,
          allowE2eeTunnel: pushOpts?.allowE2eeTunnel
        })
      } catch {
        return
      }
      if (unsupportedTargets.has(targetCtxUrl)) return
      const effectiveSnippets = pushOpts?.scrubText
        ? snippets.map((s) => ({
            ...s,
            content: pushOpts.scrubText!(s.content)
          }))
        : snippets
      const payload = buildPsionicQwen4WorkspaceContextPayload(effectiveSnippets)
      if (!payload) return
      const digest = crypto.createHash("sha256").update(payload).digest("hex").slice(0, 16)
      const key = `${sessionID}::${targetCtxUrl}`
      if (lastDigestByTarget.get(key) === digest) return
      lastDigestByTarget.set(key, digest)
      void forwardPsionicQwen4WorkspaceContext(rawBaseUrl, payload, {
        fetchImpl: pushOpts?.fetchImpl ?? opts?.fetchImpl,
        allowRemote: pushOpts?.allowRemote,
        allowPinnedHttps: pushOpts?.allowPinnedHttps,
        allowE2eeTunnel: pushOpts?.allowE2eeTunnel,
        extraHeaders: pushOpts?.extraHeaders,
        signRequest: pushOpts?.signRequest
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
export const PSIONIC_PROVIDER_ID = "psionic"
export const DEFAULT_PSIONIC_MODEL_ID = "inkling-2-mini"
export const PSIONIC_ERGO_MODEL_ID = "ergo-1.1t"
export const PSIONIC_ERGO_LOCAL_MODEL_ID = "ergo-e32-maya-s"
export const PSIONIC_QWEN4_MODEL_ID = "qwen4-35b-a3b"
export const DEFAULT_ERGO_CONTEXT_TOKENS = 131_072
export const DEFAULT_ERGO_OUTPUT_TOKENS = 16_384
export const DEFAULT_ERGO_BASE_URL = "http://127.0.0.1:8091/v1"
export const DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS = 32_768
export const DEFAULT_ERGO_LOCAL_OUTPUT_TOKENS = 8_192
export const DEFAULT_ERGO_LOCAL_BASE_URL = "http://127.0.0.1:8092/v1"
export const DEFAULT_QWEN4_CONTEXT_TOKENS = 262_144
export const MAX_QWEN4_CONTEXT_TOKENS = 1_048_576
export const DEFAULT_QWEN4_OUTPUT_TOKENS = 16_384
export const DEFAULT_QWEN4_BASE_URL = "http://127.0.0.1:8093/v1"
export const DEFAULT_QWEN4_TEMPERATURE = 0.0
export const DEFAULT_QWEN4_REPEAT_PENALTY = 1.0
export const DEFAULT_QWEN4_TOP_P = 0.95
export const DEFAULT_QWEN4_TOP_K = 40
export const MAX_QWEN4_GPU_TOP_K = 64

export type PsionicReasoningEffortInput = "off" | "low" | "medium" | "high" | "xhigh"
export type PsionicQwen4ReasoningEffort = "off" | "low" | "high" | "xhigh"

export const isPsionicQwen4ModelId = (rawModelId: string | undefined | null): boolean => {
  const clean = (rawModelId ?? "").trim().toLowerCase()
  if (clean.length === 0) return false
  let stripped = clean.startsWith(`${PSIONIC_PROVIDER_ID}/`)
    ? clean.slice(PSIONIC_PROVIDER_ID.length + 1)
    : clean
  if (stripped.startsWith("qwen/")) {
    stripped = stripped.slice("qwen/".length)
  }
  return (
    stripped === PSIONIC_QWEN4_MODEL_ID ||
    stripped === "qwen4-35b" ||
    stripped === "qwen4" ||
    clean === "oa:qwen4" ||
    stripped.startsWith("qwen4-35b-") ||
    stripped.startsWith("qwen4-35b_")
  )
}

export const isPsionicErgoLocalModelId = (rawModelId: string | undefined | null): boolean => {
  const clean = (rawModelId ?? "").trim().toLowerCase()
  const stripped = clean.startsWith(`${PSIONIC_PROVIDER_ID}/`)
    ? clean.slice(PSIONIC_PROVIDER_ID.length + 1)
    : clean
  return (
    stripped === PSIONIC_ERGO_LOCAL_MODEL_ID ||
    stripped === "ergo-32l-e48-maya-s" ||
    stripped === "ergo-e48-maya-s" ||
    stripped === "ergo-small" ||
    stripped === "ergo-local" ||
    stripped.startsWith("ergo-e32") ||
    stripped.startsWith("ergo-32l") ||
    stripped.startsWith("ergo-e48")
  )
}

export const isPsionicErgoModelId = (rawModelId: string | undefined | null): boolean => {
  const clean = (rawModelId ?? "").trim().toLowerCase()
  return (
    clean === PSIONIC_ERGO_MODEL_ID ||
    clean === `${PSIONIC_PROVIDER_ID}/${PSIONIC_ERGO_MODEL_ID}` ||
    clean === "amazon-fmr/ergo"
  )
}

export const PSIONIC_PLACEHOLDER_BASE_URL = "http://127.0.0.1:18794/v1"
export const PSIONIC_ATTACHMENT_OMITTED_TEXT =
  "[Attachment omitted: local Inkling 2 Mini is text-only]"
export const PSIONIC_ERGO_ATTACHMENT_OMITTED_TEXT =
  "[Attachment omitted: Amazon Ergo 1.1T is text-only]"
export const PSIONIC_ERGO_LOCAL_ATTACHMENT_OMITTED_TEXT =
  "[Attachment omitted: local Ergo E32 Maya-S is text-only]"
export const PSIONIC_QWEN4_VISION_OMITTED_TEXT =
  "[Attachment omitted: install the Qwen4 Vision companion (0.9 GB) in Local Models settings to enable image input]"
export const PSIONIC_QWEN4_AUDIO_OMITTED_TEXT =
  "[Attachment omitted: local Qwen4 35B-A3B does not support audio/video input]"
export const UNSUPPORTED_MEDIA_PART_TYPES = new Set([
  "image_url",
  "input_image",
  "image",
  "audio",
  "input_audio",
  "video"
])
export const IMAGE_MEDIA_PART_TYPES = new Set(["image_url", "input_image", "image"])
