/**
 * Named Workspace External N-Gram Corpus Manager (`#14824`, companion to `psionic#1273`).
 *
 * Syncs bounded, SHA-256-deduplicated workspace excerpts (`read`, `grep`, `edit`, `write`,
 * and active `git diff` hunks) into a session/worktree-scoped external N-gram corpus
 * (`psicode-<worktreeHash>-<sessionIdSlice>`) on local Psionic servers via:
 *   - `POST /v1/corpus/add`
 *   - `POST /v1/corpus/remove`
 *   - `GET  /v1/corpus/list`
 *
 * Security & Purity Invariants:
 *   1. Zero imports from `customProviders.ts`, `#capabilities/cloud`, or cloud auth modules,
 *      and zero forbidden cloud domain literals (`verify-local-bundle.ts`).
 *   2. Dual-profile zero-cloud-leakage guard across BOTH `local-psionic` (v0.2) and `cloud` (v0.3):
 *      every RPC calls `assertLocalPsionicEndpointUrl(url, { context: "workspaceCorpus" })`,
 *      rejects `isForbiddenCloudEndpointUrl(url)`, requires `isStrictLoopbackUrl(url)` (or an
 *      explicitly probed self-hosted endpoint advertising `capabilities.external_corpus === true`),
 *      and NEVER falls back to `POST /v1/workspace-context` on HTTP `404` when `!isStrictLoopbackUrl(url)`.
 */
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import {
  buildPsionicQwen4WorkspaceContextPayload,
  MAX_QWEN4_WORKSPACE_CONTEXT_BYTES,
  utf8SliceToMaxBytes,
  type Qwen4WorkspaceContextSnippet
} from "@openagentsinc/agent/providers/qwen4WorkspaceContext.ts"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  CloudEndpointBlockedError,
  assertLocalPsionicEndpointUrl,
  isForbiddenCloudEndpointUrl
} from "../runtime/localInferenceGuard.ts"
import { isStrictLoopbackHost, isStrictLoopbackUrl } from "../runtime/loopback.ts"
import { getCachedPsionicServerInfo, normalizePsionicProbeCacheKey } from "./localPsionic.ts"
import { getCachedEndpointServerInfo } from "./provider.ts"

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
export interface CorpusRemoveResponse
  extends Schema.Schema.Type<typeof CorpusRemoveResponseSchema> {}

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
const decodeJsonRecordOption = Schema.decodeUnknownOption(JsonRecordFromString)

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
}

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex")
}

function canonicalizePathSafe(rawPath: string): string {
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

/**
 * Derive a deterministic, bounded (`<= 56` ASCII bytes) corpus identifier scoped to both
 * the canonical worktree/cwd path and session ID: `psicode-<worktreeHash>-<sessionIdSlice>`.
 */
export function deriveWorkspaceCorpusId(worktreePath: string, sessionId: string): string {
  const canonicalWorktree = canonicalizePathSafe(worktreePath)
  const worktreeHash = sha256Hex(canonicalWorktree).slice(0, 12)
  const sessionSlice = sanitizeCorpusSessionSlice(sessionId)
  return `psicode-${worktreeHash}-${sessionSlice}`
}

function isDisallowedNonLoopbackHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "")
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
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "")
  if (normalized.length === 0) return false
  if (normalized === "localhost" || normalized.endsWith(".localhost")) return true
  if (isStrictLoopbackHost(normalized)) return true
  if (normalized.startsWith("::") && !normalized.startsWith("::ffff:")) {
    const tail = normalized.slice(2)
    if (isStrictLoopbackHost(`::ffff:${tail}`)) return true
  }
  return false
}

export function hasProbedExternalCorpusCapability(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0 || isForbiddenCloudEndpointUrl(trimmed)) {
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
  const localCached = getCachedPsionicServerInfo(trimmed)?.info
  if (localCached?.capabilities?.external_corpus !== undefined) {
    return localCached.capabilities.external_corpus === true
  }
  const summary = getCachedEndpointServerInfo(trimmed)
  if (summary?.capabilities?.externalCorpus !== undefined) {
    return summary.capabilities.externalCorpus === true
  }
  return false
}

/**
 * Dual-profile zero-cloud-leakage URL guard enforced on EVERY corpus HTTP call across
 * both `local-psionic` (v0.2) and `cloud` (v0.3) profiles.
 */
export function resolveSafeWorkspaceCorpusEndpoint(
  rawUrl: string,
  options?: CorpusEndpointGuardOptions
): ResolvedSafeCorpusEndpoint {
  const trimmed = assertLocalPsionicEndpointUrl(rawUrl, { context: "workspaceCorpus" })
  if (trimmed.length === 0) {
    throw new CloudEndpointBlockedError(
      rawUrl,
      "non-loopback-inference",
      "workspaceCorpus: Endpoint URL must be non-empty."
    )
  }
  if (isForbiddenCloudEndpointUrl(trimmed)) {
    throw new CloudEndpointBlockedError(
      trimmed,
      "forbidden-cloud-host",
      `workspaceCorpus: Blocked forbidden cloud endpoint '${trimmed}'.`
    )
  }

  // Reject raw `@` userinfo tricks before URL normalization
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(trimmed)
  if (!schemeMatch) {
    throw new CloudEndpointBlockedError(
      trimmed,
      "non-loopback-inference",
      `workspaceCorpus: Invalid URL '${trimmed}'.`
    )
  }
  const afterScheme = trimmed.slice(schemeMatch[0].length)
  const authorityEnd = afterScheme.search(/[/?#\\]/)
  const rawAuthority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd)
  if (rawAuthority.includes("@")) {
    throw new CloudEndpointBlockedError(
      trimmed,
      "non-loopback-inference",
      `workspaceCorpus: Refused URL with userinfo credentials '${trimmed}'.`
    )
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new CloudEndpointBlockedError(
      trimmed,
      "non-loopback-inference",
      `workspaceCorpus: Malformed URL '${trimmed}'.`
    )
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new CloudEndpointBlockedError(
      trimmed,
      "non-loopback-inference",
      `workspaceCorpus: Unsupported protocol '${parsed.protocol}' in '${trimmed}'.`
    )
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new CloudEndpointBlockedError(
      trimmed,
      "non-loopback-inference",
      `workspaceCorpus: Refused URL credentials in '${trimmed}'.`
    )
  }
  if (isDisallowedNonLoopbackHost(parsed.hostname)) {
    throw new CloudEndpointBlockedError(
      trimmed,
      "non-loopback-inference",
      `workspaceCorpus: Disallowed host '${parsed.hostname}' in '${trimmed}'.`
    )
  }

  const strictLoopback = isStrictLoopbackUrl(trimmed)
  if (!strictLoopback && isCanonicalLoopbackHostname(parsed.hostname)) {
    throw new CloudEndpointBlockedError(
      trimmed,
      "non-loopback-inference",
      `workspaceCorpus: Refused non-strict or obfuscated loopback endpoint '${trimmed}'.`
    )
  }
  if (options?.requireStrictLoopback === true && !strictLoopback) {
    throw new CloudEndpointBlockedError(
      trimmed,
      "non-loopback-inference",
      `workspaceCorpus: Legacy /v1/workspace-context fallback is strictly confined to local loopback URLs (got '${trimmed}').`
    )
  }

  if (!strictLoopback) {
    const verifiedSelfHosted =
      options?.explicitExternalCorpusCapability === true ||
      hasProbedExternalCorpusCapability(trimmed)
    if (!verifiedSelfHosted) {
      throw new CloudEndpointBlockedError(
        trimmed,
        "non-loopback-inference",
        `workspaceCorpus: Refused non-loopback endpoint '${trimmed}' without verified /server_info capabilities.external_corpus === true.`
      )
    }
  }

  const strippedPath = parsed.pathname
    .replace(/\/+$/, "")
    .replace(/\/v1\/(?:chat\/completions|responses|corpus\/(?:add|remove|list)|workspace-context)$/, "")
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

function assertFinalRouteUrlSafe(
  routeUrl: string,
  options?: CorpusEndpointGuardOptions
): string {
  const checked = assertLocalPsionicEndpointUrl(routeUrl, { context: "workspaceCorpus" })
  if (isForbiddenCloudEndpointUrl(checked)) {
    throw new CloudEndpointBlockedError(
      checked,
      "forbidden-cloud-host",
      `workspaceCorpus: Blocked forbidden cloud route '${checked}'.`
    )
  }
  if (options?.requireStrictLoopback === true && !isStrictLoopbackUrl(checked)) {
    throw new CloudEndpointBlockedError(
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
  const stripped = rawText
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "")
    .trim()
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
    return utf8SliceToMaxBytes(out, Math.max(512, Math.min(MAX_WORKSPACE_CORPUS_EXCERPT_BYTES, maxBytes)))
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

function buildHeaders(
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

async function fetchWithBoundedTimeout(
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
    explicitExternalCorpusCapability: options?.explicitExternalCorpusCapability
  })
  const routeUrl = assertFinalRouteUrlSafe(resolved.corpusAddUrl, {
    explicitExternalCorpusCapability: options?.explicitExternalCorpusCapability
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
    explicitExternalCorpusCapability: options?.explicitExternalCorpusCapability
  })
  const routeUrl = assertFinalRouteUrlSafe(resolved.corpusRemoveUrl, {
    explicitExternalCorpusCapability: options?.explicitExternalCorpusCapability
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
    explicitExternalCorpusCapability: options?.explicitExternalCorpusCapability
  })
  const routeUrl = assertFinalRouteUrlSafe(resolved.corpusListUrl, {
    explicitExternalCorpusCapability: options?.explicitExternalCorpusCapability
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

interface ActiveOriginRegistration {
  readonly baseUrl: string
  readonly corpusIds: Set<string>
  fetchImpl: typeof fetch | undefined
  apiKey: string | undefined
  extraHeaders: Readonly<Record<string, string>> | undefined
  explicitExternalCorpusCapability: boolean | undefined
}

interface ActiveOriginTargetSnapshot {
  readonly originKey: string
  readonly baseUrl: string
  readonly corpusId: string
  readonly fetchImpl: typeof fetch | undefined
  readonly apiKey: string | undefined
  readonly extraHeaders: Readonly<Record<string, string>> | undefined
  readonly explicitExternalCorpusCapability: boolean | undefined
}

interface InFlightCorpusAdd {
  readonly originKey: string
  readonly baseUrl: string
  readonly corpusId: string
  readonly generation: number
  compensatedRemoved: boolean
  readonly promise: Promise<void>
}

interface ConflictBackoffEntry {
  attempts: number
  nextAllowedAtMs: number
}

function readStringField(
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

export class WorkspaceCorpusManager {
  private readonly sessionId: string
  private worktreePath: string
  private corpusId: string
  private readonly defaultFetchImpl: typeof fetch | undefined
  private readonly debounceMs: number
  private readonly initialBackoffMs: number
  private readonly maxSyncBytes: number
  private readonly maxSyncTokens: number
  private readonly now: () => number
  private readonly gitDiffProvider: (cwd: string) => string | undefined

  private readonly excerpts = new Map<string, WorkspaceCorpusExcerpt>()
  private readonly lastSyncedDigestByTarget = new Map<string, string>()
  private readonly lastCommittedGenerationByTarget = new Map<string, number>()
  private readonly legacyNoCorpusOrigins = new Set<string>()
  private readonly backoffByOrigin = new Map<string, ConflictBackoffEntry>()
  private readonly activeByOrigin = new Map<string, ActiveOriginRegistration>()
  private readonly inFlightAdds = new Set<InFlightCorpusAdd>()
  private readonly pendingOps = new Set<Promise<unknown>>()
  private invalidationGeneration = 0
  private debounceTimer: ReturnType<typeof setTimeout> | undefined
  private pendingDebouncedTarget:
    | {
        readonly baseUrl: string
        readonly options?: WorkspaceCorpusRequestOptions | undefined
        readonly generation: number
        readonly corpusId: string
      }
    | undefined
  private disposed = false

  constructor(options: WorkspaceCorpusManagerOptions) {
    this.sessionId = options.sessionId
    this.worktreePath = canonicalizePathSafe(options.worktreePath)
    this.corpusId = deriveWorkspaceCorpusId(this.worktreePath, this.sessionId)
    this.defaultFetchImpl = options.fetchImpl
    this.debounceMs = Math.max(0, Math.floor(options.debounceMs ?? DEFAULT_CORPUS_DEBOUNCE_MS))
    this.initialBackoffMs = Math.max(
      25,
      Math.floor(options.initialBackoffMs ?? DEFAULT_CORPUS_CONFLICT_BACKOFF_MS)
    )
    this.maxSyncBytes = Math.max(
      512,
      Math.min(
        MAX_WORKSPACE_CORPUS_SYNC_BYTES,
        Math.floor(options.maxSyncBytes ?? MAX_WORKSPACE_CORPUS_SYNC_BYTES)
      )
    )
    this.maxSyncTokens = Math.max(
      64,
      Math.min(
        MAX_WORKSPACE_CORPUS_SYNC_TOKENS,
        Math.floor(options.maxSyncTokens ?? MAX_WORKSPACE_CORPUS_SYNC_TOKENS)
      )
    )
    this.now = options.now ?? (() => Date.now())
    this.gitDiffProvider = options.gitDiffProvider ?? ((cwd) => captureWorkspaceGitDiffHunks(cwd))
  }

  getCorpusId(): string {
    return this.corpusId
  }

  getWorktreePath(): string {
    return this.worktreePath
  }

  getExcerpts(): ReadonlyArray<WorkspaceCorpusExcerpt> {
    return Array.from(this.excerpts.values())
  }

  private trackPending<T>(promise: Promise<T>): Promise<T> {
    this.pendingOps.add(promise)
    void promise.finally(() => {
      this.pendingOps.delete(promise)
    })
    return promise
  }

  private upsertExcerpt(
    key: string,
    kind: WorkspaceCorpusSourceKind,
    label: string,
    rawBody: string
  ): boolean {
    if (this.disposed) return false
    const trimmedBody = utf8SliceToMaxBytes(
      rawBody.trim(),
      MAX_WORKSPACE_CORPUS_EXCERPT_BYTES - 128
    ).trim()
    if (trimmedBody.length === 0) return false
    const header =
      kind === "git_diff"
        ? "// git diff"
        : kind === "grep"
          ? `// grep: ${label}`
          : `// file: ${label}`
    const document = utf8SliceToMaxBytes(
      `${header}\n${trimmedBody}`,
      MAX_WORKSPACE_CORPUS_EXCERPT_BYTES
    )
    const sha256 = sha256Hex(document)
    const existing = this.excerpts.get(key)
    if (existing && existing.sha256 === sha256) {
      return false
    }
    if (this.excerpts.has(key)) {
      this.excerpts.delete(key)
    }
    this.excerpts.set(key, {
      key,
      kind,
      label,
      document,
      rawContent: trimmedBody,
      sha256,
      byteLength: Buffer.byteLength(document, "utf8"),
      updatedAtMs: this.now()
    })
    while (this.excerpts.size > MAX_WORKSPACE_CORPUS_TRACKED_EXCERPTS) {
      const oldest = this.excerpts.keys().next().value
      if (oldest === undefined) break
      this.excerpts.delete(oldest)
    }
    return true
  }

  private normalizeLabelPath(filePath: string): string {
    const trimmed = filePath.trim()
    if (trimmed.length === 0) return "workspace"
    const abs = path.isAbsolute(trimmed) ? trimmed : path.resolve(this.worktreePath, trimmed)
    const rel = path.relative(this.worktreePath, abs)
    if (rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      return rel
    }
    return trimmed
  }

  recordRead(filePath: string, rawOutput: string): boolean {
    const cleaned = cleanReadToolExcerpt(rawOutput)
    if (!cleaned) return false
    const label = this.normalizeLabelPath(filePath)
    return this.upsertExcerpt(`file:${label}`, "read", label, cleaned)
  }

  recordGrep(pattern: string, rawOutput: string, scopePath?: string): boolean {
    const cleaned = cleanGrepToolExcerpt(rawOutput)
    if (!cleaned) return false
    const label = scopePath ? `${pattern} (${this.normalizeLabelPath(scopePath)})` : pattern
    const keyHash = sha256Hex(label).slice(0, 12)
    return this.upsertExcerpt(`grep:${keyHash}`, "grep", label.slice(0, 96), cleaned)
  }

  recordEdit(filePath: string, newContent: string, oldContent?: string): boolean {
    const combined =
      oldContent && oldContent.trim().length > 0 && newContent.trim() !== oldContent.trim()
        ? `${newContent.trim()}`
        : newContent.trim()
    if (!combined) return false
    const label = this.normalizeLabelPath(filePath)
    return this.upsertExcerpt(`file:${label}`, "edit", label, combined)
  }

  recordWrite(filePath: string, content: string): boolean {
    if (!content.trim()) return false
    const label = this.normalizeLabelPath(filePath)
    return this.upsertExcerpt(`file:${label}`, "write", label, content)
  }

  recordGitDiff(diffText?: string): boolean {
    const resolved = diffText !== undefined ? diffText : this.gitDiffProvider(this.worktreePath)
    if (!resolved || resolved.trim().length === 0) return false
    return this.upsertExcerpt("git:diff", "git_diff", "HEAD", resolved)
  }

  recordToolExecution(input: {
    readonly toolName: string
    readonly rawArgs: string
    readonly parsedInput?: unknown
    readonly output: string
    readonly mutated?: boolean | undefined
  }): boolean {
    if (this.disposed) return false
    const rec =
      typeof input.parsedInput === "object" &&
      input.parsedInput !== null &&
      !Array.isArray(input.parsedInput)
        ? (input.parsedInput as Record<string, unknown>)
        : (() => {
            const decoded = decodeJsonRecordOption(input.rawArgs.trim() || "{}")
            return Option.isSome(decoded) ? decoded.value : {}
          })()

    let changed = false
    if (input.toolName === "read") {
      const target = readStringField(rec, ["filePath", "file_path", "path"])
      if (target) {
        changed = this.recordRead(target, input.output) || changed
      }
    } else if (input.toolName === "grep") {
      const pattern = readStringField(rec, ["pattern", "query"]) ?? "match"
      const scopePath = readStringField(rec, ["path", "glob"])
      changed = this.recordGrep(pattern, input.output, scopePath) || changed
    } else if (input.toolName === "edit") {
      const target = readStringField(rec, ["filePath", "file_path", "path"])
      const newStr = readStringField(rec, ["newString", "new_string", "content"]) ?? input.output
      const oldStr = readStringField(rec, ["oldString", "old_string"])
      if (target && newStr) {
        changed = this.recordEdit(target, newStr, oldStr) || changed
      }
      changed = this.recordGitDiff() || changed
    } else if (input.toolName === "write") {
      const target = readStringField(rec, ["filePath", "file_path", "path"])
      const content = readStringField(rec, ["content"]) ?? input.output
      if (target && content) {
        changed = this.recordWrite(target, content) || changed
      }
      changed = this.recordGitDiff() || changed
    } else if (input.mutated === true) {
      changed = this.recordGitDiff() || changed
    }
    return changed
  }

  scheduleSync(baseUrl: string, options?: WorkspaceCorpusRequestOptions): void {
    if (this.disposed) return
    const generation = this.invalidationGeneration
    const corpusId = this.corpusId
    this.pendingDebouncedTarget = { baseUrl, options, generation, corpusId }
    if (this.debounceTimer !== undefined) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = undefined
    }
    if (this.debounceMs === 0) {
      const next = this.pendingDebouncedTarget
      this.pendingDebouncedTarget = undefined
      void this.sync(next.baseUrl, next.options).catch(() => undefined)
      return
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined
      const pending = this.pendingDebouncedTarget
      this.pendingDebouncedTarget = undefined
      if (
        pending &&
        !this.disposed &&
        this.invalidationGeneration === pending.generation &&
        this.corpusId === pending.corpusId
      ) {
        void this.sync(pending.baseUrl, pending.options).catch(() => undefined)
      }
    }, this.debounceMs)
    this.debounceTimer.unref?.()
  }

  private cancelDebounceTimer(): void {
    if (this.debounceTimer !== undefined) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = undefined
    }
    this.pendingDebouncedTarget = undefined
  }

  private buildLegacySnippets(): ReadonlyArray<Qwen4WorkspaceContextSnippet> {
    const out: Array<Qwen4WorkspaceContextSnippet> = []
    for (const entry of this.excerpts.values()) {
      const action: "read" | "edit" | "write" =
        entry.kind === "edit" ? "edit" : entry.kind === "write" ? "write" : "read"
      out.push({
        path: entry.kind === "git_diff" ? ".git/HEAD.diff" : entry.label,
        action,
        content: entry.rawContent,
        updatedAtMs: entry.updatedAtMs
      })
    }
    return out
  }

  private async fallbackToStrictLoopbackWorkspaceContext(
    legacyUrl: string,
    corpusId: string,
    targetDigestKey: string,
    contentDigest: string,
    effectiveOptions: WorkspaceCorpusRequestOptions,
    isInvalidated: () => boolean
  ): Promise<WorkspaceCorpusSyncResult> {
    const checkedLegacyUrl = assertFinalRouteUrlSafe(legacyUrl, {
      requireStrictLoopback: true
    })
    const legacyPayload = buildPsionicQwen4WorkspaceContextPayload(
      this.buildLegacySnippets(),
      this.maxSyncBytes
    )
    if (!legacyPayload) {
      return { status: "empty", corpusId }
    }
    const res = await fetchWithBoundedTimeout(
      checkedLegacyUrl,
      {
        method: "POST",
        headers: buildHeaders(effectiveOptions, true),
        body: legacyPayload
      },
      effectiveOptions
    )
    if (!res.ok) {
      return {
        status: "error",
        corpusId,
        detail: `Legacy /v1/workspace-context returned HTTP ${res.status}`
      }
    }
    if (isInvalidated()) {
      return { status: "empty", corpusId, detail: "cancelled_by_lifecycle_invalidation" }
    }
    this.lastSyncedDigestByTarget.set(targetDigestKey, contentDigest)
    return { status: "fallback_workspace_context", corpusId }
  }

  async sync(
    rawBaseUrl: string,
    options?: WorkspaceCorpusRequestOptions & { readonly force?: boolean | undefined }
  ): Promise<WorkspaceCorpusSyncResult> {
    this.cancelDebounceTimer()
    const corpusId = this.corpusId
    const syncGeneration = this.invalidationGeneration
    const effectiveOptions: WorkspaceCorpusRequestOptions = {
      ...options,
      fetchImpl: options?.fetchImpl ?? this.defaultFetchImpl
    }

    // Always validate URL guard first, BEFORE checking empty/dedupe state, so cloud leakage
    // attempts fail closed deterministically even when excerpt queue is empty.
    const resolved = resolveSafeWorkspaceCorpusEndpoint(rawBaseUrl, {
      explicitExternalCorpusCapability: effectiveOptions.explicitExternalCorpusCapability
    })

    if (this.disposed) {
      return { status: "empty", corpusId }
    }

    const originKey = normalizePsionicProbeCacheKey(resolved.basePrefix)
    const packed = packWorkspaceCorpusAddPayload(this.getExcerpts(), {
      corpusId,
      maxBytes: this.maxSyncBytes,
      maxTokens: this.maxSyncTokens
    })
    if (!packed) {
      return { status: "empty", corpusId }
    }

    const targetDigestKey = `${originKey}|${corpusId}`
    if (
      options?.force !== true &&
      this.lastSyncedDigestByTarget.get(targetDigestKey) === packed.contentDigest
    ) {
      return { status: "deduped", corpusId }
    }

    const activeBackoff = this.backoffByOrigin.get(originKey)
    const now = this.now()
    if (options?.force !== true && activeBackoff && now < activeBackoff.nextAllowedAtMs) {
      return {
        status: "busy_backoff",
        corpusId,
        retryAfterMs: Math.max(1, activeBackoff.nextAllowedAtMs - now)
      }
    }

    const isInvalidated = (): boolean =>
      this.disposed ||
      this.corpusId !== corpusId ||
      this.invalidationGeneration !== syncGeneration

    let resolveInFlight!: () => void
    const inFlightDone = new Promise<void>((resolve) => {
      resolveInFlight = resolve
    })
    const inFlightEntry: InFlightCorpusAdd = {
      originKey,
      baseUrl: resolved.basePrefix,
      corpusId,
      generation: syncGeneration,
      compensatedRemoved: false,
      promise: inFlightDone
    }
    this.inFlightAdds.add(inFlightEntry)

    const compensateStaleCorpusAdd = async (): Promise<void> => {
      const newerCommitted =
        !this.disposed &&
        (this.lastCommittedGenerationByTarget.get(targetDigestKey) ?? -1) > syncGeneration &&
        (this.activeByOrigin.get(originKey)?.corpusIds.has(corpusId) ?? false)
      if (newerCommitted) {
        return
      }
      try {
        const compRes = await requestWorkspaceCorpusRemove(resolved.basePrefix, corpusId, {
          fetchImpl: effectiveOptions.fetchImpl,
          apiKey: effectiveOptions.apiKey,
          extraHeaders: effectiveOptions.extraHeaders,
          explicitExternalCorpusCapability: effectiveOptions.explicitExternalCorpusCapability,
          timeoutMs: 1_500
        })
        if (compRes.status === "ok" && compRes.response.removed) {
          inFlightEntry.compensatedRemoved = true
        }
      } catch {
        // Best-effort compensating remove on stale in-flight add
      }
    }

    const runSync = async (): Promise<WorkspaceCorpusSyncResult> => {
      try {
        if (isInvalidated()) {
          return { status: "empty", corpusId, detail: "cancelled_by_lifecycle_invalidation" }
        }
        if (this.legacyNoCorpusOrigins.has(originKey)) {
          if (!resolved.strictLoopback) {
            return { status: "unsupported", corpusId }
          }
          return await this.fallbackToStrictLoopbackWorkspaceContext(
            resolved.legacyWorkspaceContextUrl,
            corpusId,
            targetDigestKey,
            packed.contentDigest,
            effectiveOptions,
            isInvalidated
          )
        }

        let addRes: Awaited<ReturnType<typeof requestWorkspaceCorpusAdd>>
        try {
          addRes = await requestWorkspaceCorpusAdd(rawBaseUrl, packed.payload, effectiveOptions)
        } catch (err) {
          if (err instanceof CloudEndpointBlockedError) throw err
          if (isInvalidated()) {
            await compensateStaleCorpusAdd()
          }
          return {
            status: "error",
            corpusId,
            detail: err instanceof Error ? err.message : String(err)
          }
        }

        if (addRes.status === "ok") {
          if (isInvalidated()) {
            await compensateStaleCorpusAdd()
            return { status: "empty", corpusId, detail: "cancelled_by_lifecycle_invalidation" }
          }
          this.backoffByOrigin.delete(originKey)
          this.lastSyncedDigestByTarget.set(targetDigestKey, packed.contentDigest)
          this.lastCommittedGenerationByTarget.set(targetDigestKey, syncGeneration)
          let reg = this.activeByOrigin.get(originKey)
          if (!reg) {
            reg = {
              baseUrl: resolved.basePrefix,
              corpusIds: new Set<string>(),
              fetchImpl: effectiveOptions.fetchImpl,
              apiKey: effectiveOptions.apiKey,
              extraHeaders: effectiveOptions.extraHeaders,
              explicitExternalCorpusCapability: effectiveOptions.explicitExternalCorpusCapability
            }
            this.activeByOrigin.set(originKey, reg)
          } else {
            if (effectiveOptions.fetchImpl) reg.fetchImpl = effectiveOptions.fetchImpl
            if (effectiveOptions.apiKey !== undefined) reg.apiKey = effectiveOptions.apiKey
            if (effectiveOptions.extraHeaders !== undefined) {
              reg.extraHeaders = effectiveOptions.extraHeaders
            }
            if (effectiveOptions.explicitExternalCorpusCapability !== undefined) {
              reg.explicitExternalCorpusCapability =
                effectiveOptions.explicitExternalCorpusCapability
            }
          }
          reg.corpusIds.add(corpusId)
          return {
            status: "synced",
            corpusId: addRes.response.corpus_id,
            loadedTokenCount: addRes.response.loaded_token_count,
            documentsLoaded: addRes.response.documents_loaded,
            documentsTotal: addRes.response.documents_total,
            truncated: addRes.response.truncated
          }
        }

        if (addRes.status === "conflict") {
          if (isInvalidated()) {
            return { status: "empty", corpusId, detail: "cancelled_by_lifecycle_invalidation" }
          }
          const prevAttempts = this.backoffByOrigin.get(originKey)?.attempts ?? 0
          const attempts = prevAttempts + 1
          const delay = Math.min(
            MAX_CORPUS_CONFLICT_BACKOFF_MS,
            this.initialBackoffMs * 2 ** (attempts - 1)
          )
          this.backoffByOrigin.set(originKey, {
            attempts,
            nextAllowedAtMs: this.now() + delay
          })
          return {
            status: "busy_backoff",
            corpusId,
            retryAfterMs: delay
          }
        }

        if (addRes.status === "not_found") {
          this.legacyNoCorpusOrigins.add(originKey)
          if (!addRes.strictLoopback) {
            return { status: "unsupported", corpusId }
          }
          if (isInvalidated()) {
            return { status: "empty", corpusId, detail: "cancelled_by_lifecycle_invalidation" }
          }
          try {
            return await this.fallbackToStrictLoopbackWorkspaceContext(
              addRes.legacyUrl,
              corpusId,
              targetDigestKey,
              packed.contentDigest,
              effectiveOptions,
              isInvalidated
            )
          } catch (err) {
            if (err instanceof CloudEndpointBlockedError) throw err
            return {
              status: "error",
              corpusId,
              detail: err instanceof Error ? err.message : String(err)
            }
          }
        }

        return {
          status: "error",
          corpusId,
          detail: addRes.detail
        }
      } finally {
        this.inFlightAdds.delete(inFlightEntry)
        resolveInFlight()
      }
    }

    return this.trackPending(runSync())
  }

  async list(
    rawBaseUrl: string,
    options?: WorkspaceCorpusRequestOptions
  ): Promise<CorpusListResponse | undefined> {
    const res = await requestWorkspaceCorpusList(rawBaseUrl, {
      ...options,
      fetchImpl: options?.fetchImpl ?? this.defaultFetchImpl
    })
    return res.status === "ok" ? res.response : undefined
  }

  async removeFromEndpoint(
    rawBaseUrl: string,
    corpusId: string = this.corpusId,
    options?: WorkspaceCorpusRequestOptions
  ): Promise<boolean> {
    const resolved = resolveSafeWorkspaceCorpusEndpoint(rawBaseUrl, {
      explicitExternalCorpusCapability: options?.explicitExternalCorpusCapability
    })
    const originKey = normalizePsionicProbeCacheKey(resolved.basePrefix)
    const runRemove = async (): Promise<boolean> => {
      try {
        const res = await requestWorkspaceCorpusRemove(rawBaseUrl, corpusId, {
          ...options,
          fetchImpl: options?.fetchImpl ?? this.defaultFetchImpl,
          timeoutMs: options?.timeoutMs ?? 1_500
        })
        this.activeByOrigin.get(originKey)?.corpusIds.delete(corpusId)
        this.lastSyncedDigestByTarget.delete(`${originKey}|${corpusId}`)
        return res.status === "ok" && res.response.removed
      } catch (err) {
        if (err instanceof CloudEndpointBlockedError) throw err
        return false
      }
    }
    return this.trackPending(runRemove())
  }

  private takeActiveOriginTargets(
    filterCorpusId?: string
  ): ReadonlyArray<ActiveOriginTargetSnapshot> {
    const out: Array<ActiveOriginTargetSnapshot> = []
    for (const [originKey, reg] of this.activeByOrigin.entries()) {
      const ids = filterCorpusId
        ? reg.corpusIds.has(filterCorpusId)
          ? [filterCorpusId]
          : []
        : Array.from(reg.corpusIds)
      for (const id of ids) {
        reg.corpusIds.delete(id)
        const targetKey = `${originKey}|${id}`
        this.lastSyncedDigestByTarget.delete(targetKey)
        this.lastCommittedGenerationByTarget.delete(targetKey)
        out.push({
          originKey,
          baseUrl: reg.baseUrl,
          corpusId: id,
          fetchImpl: reg.fetchImpl,
          apiKey: reg.apiKey,
          extraHeaders: reg.extraHeaders,
          explicitExternalCorpusCapability: reg.explicitExternalCorpusCapability
        })
      }
      if (reg.corpusIds.size === 0) {
        this.activeByOrigin.delete(originKey)
      }
    }
    return out
  }

  private async drainAndRemoveInvalidatedCorpora(
    barrierGeneration: number,
    initialTargets: ReadonlyArray<ActiveOriginTargetSnapshot>,
    filterCorpusId?: string,
    overrideOptions?: WorkspaceCorpusRequestOptions
  ): Promise<number> {
    const observedInFlight = new Set<InFlightCorpusAdd>()
    while (true) {
      const matching = Array.from(this.inFlightAdds).filter(
        (entry) =>
          entry.generation < barrierGeneration &&
          (filterCorpusId === undefined || entry.corpusId === filterCorpusId) &&
          !observedInFlight.has(entry)
      )
      if (matching.length === 0) break
      for (const entry of matching) {
        observedInFlight.add(entry)
      }
      await Promise.allSettled(matching.map((entry) => entry.promise))
    }

    const compensatedTargetKeys = new Set<string>()
    let compensatedCount = 0
    for (const entry of observedInFlight) {
      if (entry.compensatedRemoved) {
        const key = `${entry.originKey}|${entry.corpusId}`
        if (!compensatedTargetKeys.has(key)) {
          compensatedTargetKeys.add(key)
          compensatedCount += 1
        }
      }
    }

    const tasks: Array<Promise<boolean>> = []
    for (const target of initialTargets) {
      const targetKey = `${target.originKey}|${target.corpusId}`
      if (compensatedTargetKeys.has(targetKey)) {
        continue
      }
      tasks.push(
        requestWorkspaceCorpusRemove(target.baseUrl, target.corpusId, {
          fetchImpl: overrideOptions?.fetchImpl ?? target.fetchImpl ?? this.defaultFetchImpl,
          apiKey: overrideOptions?.apiKey ?? target.apiKey,
          extraHeaders: overrideOptions?.extraHeaders ?? target.extraHeaders,
          explicitExternalCorpusCapability:
            overrideOptions?.explicitExternalCorpusCapability ??
            target.explicitExternalCorpusCapability,
          timeoutMs: overrideOptions?.timeoutMs ?? 1_500,
          signal: overrideOptions?.signal
        })
          .then((r) => r.status === "ok" && r.response.removed)
          .catch(() => false)
      )
    }

    const removedFromSnapshot =
      tasks.length === 0 ? 0 : (await Promise.all(tasks)).filter(Boolean).length
    return compensatedCount + removedFromSnapshot
  }

  /**
   * Clear local workspace excerpts and remove active server corpora (invoked on `/clear`).
   */
  clearAndRemove(options?: WorkspaceCorpusRequestOptions): Promise<number> {
    this.cancelDebounceTimer()
    const barrierGen = ++this.invalidationGeneration
    this.excerpts.clear()
    this.lastSyncedDigestByTarget.clear()
    this.lastCommittedGenerationByTarget.clear()
    this.backoffByOrigin.clear()
    const snapshot = this.takeActiveOriginTargets(undefined)
    return this.trackPending(
      this.drainAndRemoveInvalidatedCorpora(barrierGen, snapshot, undefined, options)
    )
  }

  /**
   * Rotate `corpus_id` when switching git worktrees (`enter_worktree` / `exit_worktree`)
   * and remove the previous worktree's corpus from any active Psionic endpoints.
   */
  switchWorktree(
    nextWorktreePath: string,
    options?: WorkspaceCorpusRequestOptions
  ): { readonly previousCorpusId: string; readonly nextCorpusId: string; readonly removal: Promise<number> } {
    this.cancelDebounceTimer()
    const previousCorpusId = this.corpusId
    const canonicalNext = canonicalizePathSafe(nextWorktreePath)
    const nextCorpusId = deriveWorkspaceCorpusId(canonicalNext, this.sessionId)
    this.worktreePath = canonicalNext
    this.corpusId = nextCorpusId
    this.excerpts.clear()
    if (previousCorpusId === nextCorpusId) {
      return { previousCorpusId, nextCorpusId, removal: Promise.resolve(0) }
    }
    const barrierGen = ++this.invalidationGeneration
    for (const key of Array.from(this.lastSyncedDigestByTarget.keys())) {
      if (key.endsWith(`|${previousCorpusId}`)) {
        this.lastSyncedDigestByTarget.delete(key)
        this.lastCommittedGenerationByTarget.delete(key)
      }
    }
    const snapshot = this.takeActiveOriginTargets(previousCorpusId)
    const removal = this.trackPending(
      this.drainAndRemoveInvalidatedCorpora(barrierGen, snapshot, previousCorpusId, options)
    )
    return { previousCorpusId, nextCorpusId, removal }
  }

  async awaitIdle(): Promise<void> {
    while (this.pendingOps.size > 0) {
      await Promise.allSettled(Array.from(this.pendingOps))
    }
  }

  /**
   * Graceful shutdown cleanup: cancels timers, removes all active session corpora,
   * and drains any in-flight corpus RPCs.
   */
  async dispose(options?: WorkspaceCorpusRequestOptions): Promise<void> {
    this.cancelDebounceTimer()
    this.disposed = true
    const barrierGen = ++this.invalidationGeneration
    this.excerpts.clear()
    this.lastSyncedDigestByTarget.clear()
    this.lastCommittedGenerationByTarget.clear()
    this.backoffByOrigin.clear()
    const snapshot = this.takeActiveOriginTargets(undefined)
    await this.trackPending(
      this.drainAndRemoveInvalidatedCorpora(barrierGen, snapshot, undefined, options)
    )
    await this.awaitIdle()
  }
}
