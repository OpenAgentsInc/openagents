import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { isStrictLoopbackHost, isStrictLoopbackUrl } from "../../../protocol/loopback.ts"
import {
  MAX_QWEN4_WORKSPACE_CONTEXT_BYTES,
  utf8SliceToMaxBytes
} from "../../../providers/qwen4WorkspaceContext.ts"
import {
  LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER,
  getCachedEndpointServerInfo,
  type ProviderRuntimeAdapter
} from "../../providers/index.ts"

export const MAX_WORKSPACE_CORPUS_SYNC_BYTES = MAX_QWEN4_WORKSPACE_CONTEXT_BYTES
export const MAX_WORKSPACE_CORPUS_SYNC_TOKENS = 32_768
export const MAX_WORKSPACE_CORPUS_EXCERPT_BYTES = 24 * 1024
export const MAX_WORKSPACE_CORPUS_TRACKED_EXCERPTS = 24
export const DEFAULT_CORPUS_DEBOUNCE_MS = 120
export const DEFAULT_CORPUS_CONFLICT_BACKOFF_MS = 250
export const MAX_CORPUS_CONFLICT_BACKOFF_MS = 4_000
export const DEFAULT_CORPUS_RPC_TIMEOUT_MS = 3_000
const GIT_DIFF_TIMEOUT_MS = 1_500

export const CorpusAddResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  status: Schema.optionalKey(Schema.String),
  corpus_id: Schema.String,
  loaded_token_count: Schema.Number,
  documents_loaded: Schema.Number,
  documents_total: Schema.Number,
  truncated: Schema.Boolean
})
export interface CorpusAddResponse extends Schema.Schema.Type<typeof CorpusAddResponseSchema> {}

export const CorpusRemoveResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  status: Schema.optionalKey(Schema.String),
  corpus_id: Schema.String,
  removed: Schema.Boolean
})
export interface CorpusRemoveResponse extends Schema.Schema.Type<
  typeof CorpusRemoveResponseSchema
> {}

export const CorpusListEntrySchema = Schema.Struct({
  corpus_id: Schema.String,
  token_count: Schema.Number,
  documents: Schema.Number
})
export interface CorpusListEntry extends Schema.Schema.Type<typeof CorpusListEntrySchema> {}

export const CorpusListResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  corpora: Schema.Array(CorpusListEntrySchema),
  total_tokens: Schema.Number
})
export interface CorpusListResponse extends Schema.Schema.Type<typeof CorpusListResponseSchema> {}

const CorpusAddResponseJson = Schema.fromJsonString(CorpusAddResponseSchema)
const CorpusRemoveResponseJson = Schema.fromJsonString(CorpusRemoveResponseSchema)
const CorpusListResponseJson = Schema.fromJsonString(CorpusListResponseSchema)
const JsonRecordFromString = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
export const decodeJsonRecordOption = Schema.decodeUnknownOption(JsonRecordFromString)

export type WorkspaceCorpusSourceKind = "read" | "grep" | "edit" | "write" | "git_diff"

export interface WorkspaceCorpusExcerpt {
  readonly key: string
  readonly kind: WorkspaceCorpusSourceKind
  readonly label: string
  readonly document: string
  readonly rawContent: string
  readonly sha256: string
  readonly byteLength: number
  readonly updatedAtMs: number
}

export interface PackedCorpusAddPayload {
  readonly corpus_id: string
  readonly documents: ReadonlyArray<string>
  readonly max_tokens: number
}

export interface CorpusEndpointGuardOptions {
  readonly requireStrictLoopback?: boolean | undefined
  readonly explicitExternalCorpusCapability?: boolean | undefined
  readonly runtimeAdapter?: ProviderRuntimeAdapter | undefined
}

export interface ResolvedSafeCorpusEndpoint {
  readonly basePrefix: string
  readonly strictLoopback: boolean
  readonly corpusAddUrl: string
  readonly corpusRemoveUrl: string
  readonly corpusListUrl: string
  readonly legacyWorkspaceContextUrl: string
}

export interface WorkspaceCorpusRequestOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly apiKey?: string | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly timeoutMs?: number | undefined
  readonly signal?: AbortSignal | undefined
  readonly explicitExternalCorpusCapability?: boolean | undefined
  readonly runtimeAdapter?: ProviderRuntimeAdapter | undefined
}

export type WorkspaceCorpusSyncResult =
  | {
      readonly status: "synced"
      readonly corpusId: string
      readonly loadedTokenCount: number
      readonly documentsLoaded: number
      readonly documentsTotal: number
      readonly truncated: boolean
    }
  | {
      readonly status: "fallback_workspace_context"
      readonly corpusId: string
    }
  | {
      readonly status: "busy_backoff"
      readonly corpusId: string
      readonly retryAfterMs: number
    }
  | {
      readonly status: "deduped" | "empty" | "unsupported" | "error"
      readonly corpusId: string
      readonly detail?: string | undefined
    }

export interface WorkspaceCorpusManagerOptions {
  readonly sessionId: string
  readonly worktreePath: string
  readonly fetchImpl?: typeof fetch | undefined
  readonly debounceMs?: number | undefined
  readonly initialBackoffMs?: number | undefined
  readonly maxSyncBytes?: number | undefined
  readonly maxSyncTokens?: number | undefined
  readonly now?: (() => number) | undefined
  readonly gitDiffProvider?: ((cwd: string) => string | undefined) | undefined
  readonly runtimeAdapter?: ProviderRuntimeAdapter | undefined
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex")
}

export function canonicalizePathSafe(rawPath: string): string {
  const trimmed = rawPath.trim()
  const resolved = path.resolve(trimmed.length > 0 ? trimmed : ".")
  try {
    return fs.realpathSync.native(resolved)
  } catch {
    return resolved
  }
}

function sanitizeCorpusSessionSlice(sessionId: string): string {
  const cleaned = sessionId
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
  if (cleaned.length === 0) return "session"
  return cleaned.slice(-24)
}

export function deriveWorkspaceCorpusId(worktreePath: string, sessionId: string): string {
  const canonicalWorktree = canonicalizePathSafe(worktreePath)
  const worktreeHash = sha256Hex(canonicalWorktree).slice(0, 12)
  const sessionSlice = sanitizeCorpusSessionSlice(sessionId)
  return `psicode-${worktreeHash}-${sessionSlice}`
}

function isDisallowedNonLoopbackHost(hostname: string): boolean {
  const lower = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "")
  if (
    lower.length === 0 ||
    lower === "0.0.0.0" ||
    lower === "::" ||
    lower === "0:0:0:0:0:0:0:0" ||
    lower.startsWith("169.254.") ||
    lower.startsWith("fe80:")
  ) {
    return true
  }
  return false
}

function isCanonicalLoopbackHostname(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "")
  if (normalized.length === 0) return false
  if (normalized === "localhost" || normalized.endsWith(".localhost")) return true
  if (isStrictLoopbackHost(normalized)) return true
  if (normalized.startsWith("::") && !normalized.startsWith("::ffff:")) {
    const tail = normalized.slice(2)
    if (isStrictLoopbackHost(`::ffff:${tail}`)) return true
  }
  return false
}

export function hasProbedExternalCorpusCapability(
  rawUrl: string,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): boolean {
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0 || runtimeAdapter.isForbiddenCloudEndpointUrl(trimmed)) {
    return false
  }
  if (!isStrictLoopbackUrl(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      if (isCanonicalLoopbackHostname(parsed.hostname)) {
        return false
      }
    } catch {
      return false
    }
  }
  const localCached = runtimeAdapter.getCachedPsionicServerInfo(trimmed)?.info
  if (localCached?.capabilities?.external_corpus !== undefined) {
    return localCached.capabilities.external_corpus === true
  }
  const summary = getCachedEndpointServerInfo(trimmed, runtimeAdapter)
  if (summary?.capabilities?.externalCorpus !== undefined) {
    return summary.capabilities.externalCorpus === true
  }
  return false
}

export function resolveSafeWorkspaceCorpusEndpoint(
  rawUrl: string,
  options?: CorpusEndpointGuardOptions
): ResolvedSafeCorpusEndpoint {
  const runtimeAdapter = options?.runtimeAdapter ?? LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
  const trimmed = runtimeAdapter.assertLocalPsionicEndpointUrl(rawUrl, {
    context: "workspaceCorpus"
  })
  if (trimmed.length === 0) {
    throw runtimeAdapter.makeBlockedEndpointError(
      rawUrl,
      "non-loopback-inference",
      "workspaceCorpus: Endpoint URL must be non-empty."
    )
  }
  if (runtimeAdapter.isForbiddenCloudEndpointUrl(trimmed)) {
    throw runtimeAdapter.makeBlockedEndpointError(
      trimmed,
      "forbidden-cloud-host",
      `workspaceCorpus: Blocked forbidden cloud endpoint '${trimmed}'.`
    )
  }
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(trimmed)
  if (!schemeMatch) {
    throw runtimeAdapter.makeBlockedEndpointError(
      trimmed,
      "non-loopback-inference",
      `workspaceCorpus: Invalid URL '${trimmed}'.`
    )
  }
  const afterScheme = trimmed.slice(schemeMatch[0].length)
  const authorityEnd = afterScheme.search(/[/?#\\]/)
  const rawAuthority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd)
  if (rawAuthority.includes("@")) {
    throw runtimeAdapter.makeBlockedEndpointError(
      trimmed,
      "non-loopback-inference",
      `workspaceCorpus: Refused URL with userinfo credentials '${trimmed}'.`
    )
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw runtimeAdapter.makeBlockedEndpointError(
      trimmed,
      "non-loopback-inference",
      `workspaceCorpus: Malformed URL '${trimmed}'.`
    )
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw runtimeAdapter.makeBlockedEndpointError(
      trimmed,
      "non-loopback-inference",
      `workspaceCorpus: Unsupported protocol '${parsed.protocol}' in '${trimmed}'.`
    )
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw runtimeAdapter.makeBlockedEndpointError(
      trimmed,
      "non-loopback-inference",
      `workspaceCorpus: Refused URL credentials in '${trimmed}'.`
    )
  }
  if (isDisallowedNonLoopbackHost(parsed.hostname)) {
    throw runtimeAdapter.makeBlockedEndpointError(
      trimmed,
      "non-loopback-inference",
      `workspaceCorpus: Disallowed host '${parsed.hostname}' in '${trimmed}'.`
    )
  }
  const strictLoopback = isStrictLoopbackUrl(trimmed)
  if (!strictLoopback && isCanonicalLoopbackHostname(parsed.hostname)) {
    throw runtimeAdapter.makeBlockedEndpointError(
      trimmed,
      "non-loopback-inference",
      `workspaceCorpus: Refused non-strict or obfuscated loopback endpoint '${trimmed}'.`
    )
  }
  if (options?.requireStrictLoopback === true && !strictLoopback) {
    throw runtimeAdapter.makeBlockedEndpointError(
      trimmed,
      "non-loopback-inference",
      `workspaceCorpus: Legacy /v1/workspace-context fallback is strictly confined to local loopback URLs (got '${trimmed}').`
    )
  }
  if (!strictLoopback) {
    const verifiedSelfHosted =
      options?.explicitExternalCorpusCapability === true ||
      hasProbedExternalCorpusCapability(trimmed, runtimeAdapter)
    if (!verifiedSelfHosted) {
      throw runtimeAdapter.makeBlockedEndpointError(
        trimmed,
        "non-loopback-inference",
        `workspaceCorpus: Refused non-loopback endpoint '${trimmed}' without verified /server_info capabilities.external_corpus === true.`
      )
    }
  }
  const strippedPath = parsed.pathname
    .replace(/\/+$/, "")
    .replace(
      /\/v1\/(?:chat\/completions|responses|corpus\/(?:add|remove|list)|workspace-context)$/,
      ""
    )
    .replace(/\/(?:add_external_corpus|remove_external_corpus|list_external_corpora)$/, "")
    .replace(/\/v1$/, "")
    .replace(/\/+$/, "")
  const basePrefix = `${parsed.origin}${strippedPath}`
  return {
    basePrefix,
    strictLoopback,
    corpusAddUrl: `${basePrefix}/v1/corpus/add`,
    corpusRemoveUrl: `${basePrefix}/v1/corpus/remove`,
    corpusListUrl: `${basePrefix}/v1/corpus/list`,
    legacyWorkspaceContextUrl: `${basePrefix}/v1/workspace-context`
  }
}

export function assertFinalRouteUrlSafe(
  routeUrl: string,
  options?: CorpusEndpointGuardOptions
): string {
  const runtimeAdapter = options?.runtimeAdapter ?? LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
  const checked = runtimeAdapter.assertLocalPsionicEndpointUrl(routeUrl, {
    context: "workspaceCorpus"
  })
  if (runtimeAdapter.isForbiddenCloudEndpointUrl(checked)) {
    throw runtimeAdapter.makeBlockedEndpointError(
      checked,
      "forbidden-cloud-host",
      `workspaceCorpus: Blocked forbidden cloud route '${checked}'.`
    )
  }
  if (options?.requireStrictLoopback === true && !isStrictLoopbackUrl(checked)) {
    throw runtimeAdapter.makeBlockedEndpointError(
      checked,
      "non-loopback-inference",
      `workspaceCorpus: Route '${checked}' requires strict local loopback.`
    )
  }
  return checked
}

const READ_LINE_GUTTER_RE = /^\s*\d+\s*[|:\t]\s?/

export function cleanReadToolExcerpt(rawText: string): string {
  if (!rawText) return ""
  const stripped = rawText
    .replace(/\[Psionic Read Window:[^\]]*\]/g, "")
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "")
    .trim()
  if (!stripped) return ""
  const lines = stripped.split(/\r?\n/)
  let gutterCount = 0
  const sampleCount = Math.min(lines.length, 8)
  for (let i = 0; i < sampleCount; i += 1) {
    if (READ_LINE_GUTTER_RE.test(lines[i]!)) gutterCount += 1
  }
  const removeGutter = sampleCount > 0 && gutterCount >= Math.ceil(sampleCount * 0.6)
  return (removeGutter ? lines.map((l) => l.replace(READ_LINE_GUTTER_RE, "")) : lines)
    .join("\n")
    .trim()
}

export function cleanGrepToolExcerpt(rawText: string): string {
  if (!rawText) return ""
  const stripped = rawText.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "").trim()
  if (!stripped || /^no matches\b/i.test(stripped)) return ""
  return stripped
}

export function captureWorkspaceGitDiffHunks(
  cwd: string,
  maxBytes: number = 16 * 1024
): string | undefined {
  try {
    const out = execFileSync(
      "git",
      ["diff", "--no-color", "--no-ext-diff", "--unified=3", "HEAD"],
      {
        cwd,
        encoding: "utf8",
        timeout: GIT_DIFF_TIMEOUT_MS,
        maxBuffer: 256 * 1024,
        stdio: ["ignore", "pipe", "pipe"]
      }
    ).trim()
    if (out.length === 0) return undefined
    return utf8SliceToMaxBytes(
      out,
      Math.max(512, Math.min(MAX_WORKSPACE_CORPUS_EXCERPT_BYTES, maxBytes))
    )
  } catch {
    return undefined
  }
}

export function packWorkspaceCorpusAddPayload(
  excerpts: ReadonlyArray<WorkspaceCorpusExcerpt>,
  options: {
    readonly corpusId: string
    readonly maxBytes?: number | undefined
    readonly maxTokens?: number | undefined
  }
): {
  readonly payload: PackedCorpusAddPayload
  readonly serializedBody: string
  readonly byteLength: number
  readonly contentDigest: string
} | null {
  const corpusId = options.corpusId.trim()
  if (corpusId.length === 0 || Buffer.byteLength(corpusId, "utf8") > 127) {
    return null
  }
  const hardByteCap = Math.max(
    512,
    Math.min(
      MAX_WORKSPACE_CORPUS_SYNC_BYTES,
      Math.floor(options.maxBytes ?? MAX_WORKSPACE_CORPUS_SYNC_BYTES)
    )
  )
  const maxTokens = Math.max(
    64,
    Math.min(
      MAX_WORKSPACE_CORPUS_SYNC_TOKENS,
      Math.floor(options.maxTokens ?? MAX_WORKSPACE_CORPUS_SYNC_TOKENS)
    )
  )
  const sorted = [...excerpts]
    .filter((e) => e.document.trim().length > 0)
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
  if (sorted.length === 0) return null
  const seenDigests = new Set<string>()
  const documents: Array<string> = []
  const perDocCap = Math.min(MAX_WORKSPACE_CORPUS_EXCERPT_BYTES, Math.max(256, hardByteCap - 160))
  for (const item of sorted) {
    if (seenDigests.has(item.sha256)) continue
    seenDigests.add(item.sha256)
    const baseJsonBytes = Buffer.byteLength(
      JSON.stringify({
        corpus_id: corpusId,
        documents,
        max_tokens: maxTokens
      }),
      "utf8"
    )
    const remaining = hardByteCap - baseJsonBytes - 32
    if (remaining < 48) break
    let candidate = utf8SliceToMaxBytes(item.document, Math.min(perDocCap, remaining)).trim()
    while (candidate.length > 0) {
      const nextDocs = [...documents, candidate]
      const nextPayload: PackedCorpusAddPayload = {
        corpus_id: corpusId,
        documents: nextDocs,
        max_tokens: maxTokens
      }
      const nextJson = JSON.stringify(nextPayload)
      const nextBytes = Buffer.byteLength(nextJson, "utf8")
      if (nextBytes <= hardByteCap) {
        documents.push(candidate)
        break
      }
      const excess = nextBytes - hardByteCap
      const curCandidateBytes = Buffer.byteLength(candidate, "utf8")
      const nextTarget = curCandidateBytes - Math.max(excess + 16, 48)
      if (nextTarget < 32) break
      candidate = utf8SliceToMaxBytes(candidate, nextTarget).trim()
    }
  }
  if (documents.length === 0) return null
  const payload: PackedCorpusAddPayload = {
    corpus_id: corpusId,
    documents,
    max_tokens: maxTokens
  }
  const serializedBody = JSON.stringify(payload)
  const byteLength = Buffer.byteLength(serializedBody, "utf8")
  if (byteLength > hardByteCap) return null
  const contentDigest = sha256Hex(`${corpusId}\n${maxTokens}\n${documents.join("\0")}`)
  return {
    payload,
    serializedBody,
    byteLength,
    contentDigest
  }
}

export function buildHeaders(
  options?: WorkspaceCorpusRequestOptions,
  includeJsonContentType = true
): Record<string, string> {
  const headers: Record<string, string> = {}
  if (includeJsonContentType) {
    headers["content-type"] = "application/json"
  }
  headers["accept"] = "application/json"
  if (options?.extraHeaders) {
    for (const [k, v] of Object.entries(options.extraHeaders)) {
      headers[k] = v
    }
  }
  if (options?.apiKey && options.apiKey.trim().length > 0) {
    headers["authorization"] = `Bearer ${options.apiKey.trim()}`
  }
  return headers
}

export async function fetchWithBoundedTimeout(
  url: string,
  init: RequestInit,
  options?: WorkspaceCorpusRequestOptions
): Promise<Response> {
  const fetchImpl = options?.fetchImpl ?? fetch
  const timeoutMs = Math.max(
    100,
    Math.min(15_000, Math.floor(options?.timeoutMs ?? DEFAULT_CORPUS_RPC_TIMEOUT_MS))
  )
  const controller = new AbortController()
  const onParentAbort = (): void => controller.abort()
  if (options?.signal) {
    if (options.signal.aborted) controller.abort()
    else options.signal.addEventListener("abort", onParentAbort, { once: true })
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal
    })
  } finally {
    clearTimeout(timer)
    options?.signal?.removeEventListener("abort", onParentAbort)
  }
}

export async function requestWorkspaceCorpusAdd(
  rawBaseUrl: string,
  payload: PackedCorpusAddPayload,
  options?: WorkspaceCorpusRequestOptions
): Promise<
  | { readonly status: "ok"; readonly response: CorpusAddResponse }
  | { readonly status: "not_found"; readonly strictLoopback: boolean; readonly legacyUrl: string }
  | { readonly status: "conflict" }
  | { readonly status: "error"; readonly httpStatus?: number; readonly detail: string }
> {
  const resolved = resolveSafeWorkspaceCorpusEndpoint(rawBaseUrl, {
    explicitExternalCorpusCapability: options?.explicitExternalCorpusCapability,
    runtimeAdapter: options?.runtimeAdapter
  })
  const routeUrl = assertFinalRouteUrlSafe(resolved.corpusAddUrl, {
    explicitExternalCorpusCapability: options?.explicitExternalCorpusCapability,
    runtimeAdapter: options?.runtimeAdapter
  })
  const strictBody = JSON.stringify({
    corpus_id: payload.corpus_id,
    documents: payload.documents,
    max_tokens: payload.max_tokens
  })
  const res = await fetchWithBoundedTimeout(
    routeUrl,
    {
      method: "POST",
      headers: buildHeaders(options, true),
      body: strictBody
    },
    options
  )
  if (res.status === 404 || res.status === 405 || res.status === 501) {
    return {
      status: "not_found",
      strictLoopback: resolved.strictLoopback,
      legacyUrl: resolved.legacyWorkspaceContextUrl
    }
  }
  if (res.status === 409) {
    return { status: "conflict" }
  }
  const bodyText = await res.text().catch(() => "")
  if (!res.ok) {
    return {
      status: "error",
      httpStatus: res.status,
      detail: `HTTP ${res.status}${bodyText ? `: ${bodyText.slice(0, 160)}` : ""}`
    }
  }
  const decoded = Schema.decodeUnknownOption(CorpusAddResponseJson)(bodyText)
  if (Option.isSome(decoded) && decoded.value.ok) {
    return { status: "ok", response: decoded.value }
  }
  return {
    status: "error",
    httpStatus: res.status,
    detail: `Invalid /v1/corpus/add response payload: ${bodyText.slice(0, 160)}`
  }
}

export async function requestWorkspaceCorpusRemove(
  rawBaseUrl: string,
  corpusId: string,
  options?: WorkspaceCorpusRequestOptions
): Promise<
  | { readonly status: "ok"; readonly response: CorpusRemoveResponse }
  | { readonly status: "not_found" }
  | { readonly status: "error"; readonly httpStatus?: number; readonly detail: string }
> {
  const trimmedId = corpusId.trim()
  if (trimmedId.length === 0 || Buffer.byteLength(trimmedId, "utf8") > 127) {
    return { status: "error", detail: "Invalid corpus_id for /v1/corpus/remove" }
  }
  const resolved = resolveSafeWorkspaceCorpusEndpoint(rawBaseUrl, {
    explicitExternalCorpusCapability: options?.explicitExternalCorpusCapability,
    runtimeAdapter: options?.runtimeAdapter
  })
  const routeUrl = assertFinalRouteUrlSafe(resolved.corpusRemoveUrl, {
    explicitExternalCorpusCapability: options?.explicitExternalCorpusCapability,
    runtimeAdapter: options?.runtimeAdapter
  })
  const res = await fetchWithBoundedTimeout(
    routeUrl,
    {
      method: "POST",
      headers: buildHeaders(options, true),
      body: JSON.stringify({ corpus_id: trimmedId })
    },
    options
  )
  if (res.status === 404 || res.status === 405 || res.status === 501) {
    return { status: "not_found" }
  }
  const bodyText = await res.text().catch(() => "")
  if (!res.ok) {
    return {
      status: "error",
      httpStatus: res.status,
      detail: `HTTP ${res.status}${bodyText ? `: ${bodyText.slice(0, 160)}` : ""}`
    }
  }
  const decoded = Schema.decodeUnknownOption(CorpusRemoveResponseJson)(bodyText)
  if (Option.isSome(decoded)) {
    return { status: "ok", response: decoded.value }
  }
  return {
    status: "error",
    httpStatus: res.status,
    detail: `Invalid /v1/corpus/remove response payload: ${bodyText.slice(0, 160)}`
  }
}

export async function requestWorkspaceCorpusList(
  rawBaseUrl: string,
  options?: WorkspaceCorpusRequestOptions
): Promise<
  | { readonly status: "ok"; readonly response: CorpusListResponse }
  | { readonly status: "not_found" }
  | { readonly status: "error"; readonly httpStatus?: number; readonly detail: string }
> {
  const resolved = resolveSafeWorkspaceCorpusEndpoint(rawBaseUrl, {
    explicitExternalCorpusCapability: options?.explicitExternalCorpusCapability,
    runtimeAdapter: options?.runtimeAdapter
  })
  const routeUrl = assertFinalRouteUrlSafe(resolved.corpusListUrl, {
    explicitExternalCorpusCapability: options?.explicitExternalCorpusCapability,
    runtimeAdapter: options?.runtimeAdapter
  })
  const res = await fetchWithBoundedTimeout(
    routeUrl,
    {
      method: "GET",
      headers: buildHeaders(options, false)
    },
    options
  )
  if (res.status === 404 || res.status === 405 || res.status === 501) {
    return { status: "not_found" }
  }
  const bodyText = await res.text().catch(() => "")
  if (!res.ok) {
    return {
      status: "error",
      httpStatus: res.status,
      detail: `HTTP ${res.status}${bodyText ? `: ${bodyText.slice(0, 160)}` : ""}`
    }
  }
  const decoded = Schema.decodeUnknownOption(CorpusListResponseJson)(bodyText)
  if (Option.isSome(decoded)) {
    return { status: "ok", response: decoded.value }
  }
  return {
    status: "error",
    httpStatus: res.status,
    detail: `Invalid /v1/corpus/list response payload: ${bodyText.slice(0, 160)}`
  }
}

export interface ActiveOriginRegistration {
  readonly baseUrl: string
  readonly corpusIds: Set<string>
  fetchImpl: typeof fetch | undefined
  apiKey: string | undefined
  extraHeaders: Readonly<Record<string, string>> | undefined
  explicitExternalCorpusCapability: boolean | undefined
}

export interface ActiveOriginTargetSnapshot {
  readonly originKey: string
  readonly baseUrl: string
  readonly corpusId: string
  readonly fetchImpl: typeof fetch | undefined
  readonly apiKey: string | undefined
  readonly extraHeaders: Readonly<Record<string, string>> | undefined
  readonly explicitExternalCorpusCapability: boolean | undefined
}

export interface InFlightCorpusAdd {
  readonly originKey: string
  readonly baseUrl: string
  readonly corpusId: string
  readonly generation: number
  compensatedRemoved: boolean
  readonly promise: Promise<void>
}

export interface ConflictBackoffEntry {
  attempts: number
  nextAllowedAtMs: number
}

export function readStringField(
  rec: Readonly<Record<string, unknown>>,
  keys: ReadonlyArray<string>
): string | undefined {
  for (const k of keys) {
    const val = rec[k]
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim()
    }
  }
  return undefined
}
