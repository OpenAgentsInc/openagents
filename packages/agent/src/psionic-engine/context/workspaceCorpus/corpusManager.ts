import path from "node:path"
import * as Option from "effect/Option"
import {
  buildPsionicQwen4WorkspaceContextPayload,
  utf8SliceToMaxBytes,
  type Qwen4WorkspaceContextSnippet
} from "../../../providers/qwen4WorkspaceContext.ts"
import {
  LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER,
  type ProviderRuntimeAdapter
} from "../../providers/index.ts"
import {
  DEFAULT_CORPUS_CONFLICT_BACKOFF_MS,
  DEFAULT_CORPUS_DEBOUNCE_MS,
  MAX_CORPUS_CONFLICT_BACKOFF_MS,
  MAX_WORKSPACE_CORPUS_EXCERPT_BYTES,
  MAX_WORKSPACE_CORPUS_SYNC_BYTES,
  MAX_WORKSPACE_CORPUS_SYNC_TOKENS,
  MAX_WORKSPACE_CORPUS_TRACKED_EXCERPTS,
  assertFinalRouteUrlSafe,
  buildHeaders,
  canonicalizePathSafe,
  captureWorkspaceGitDiffHunks,
  cleanGrepToolExcerpt,
  cleanReadToolExcerpt,
  decodeJsonRecordOption,
  deriveWorkspaceCorpusId,
  fetchWithBoundedTimeout,
  hasProbedExternalCorpusCapability,
  packWorkspaceCorpusAddPayload,
  readStringField,
  requestWorkspaceCorpusAdd,
  requestWorkspaceCorpusList,
  requestWorkspaceCorpusRemove,
  resolveSafeWorkspaceCorpusEndpoint,
  sha256Hex,
  type ActiveOriginRegistration,
  type ActiveOriginTargetSnapshot,
  type ConflictBackoffEntry,
  type CorpusEndpointGuardOptions,
  type CorpusListResponse,
  type InFlightCorpusAdd,
  type PackedCorpusAddPayload,
  type WorkspaceCorpusExcerpt,
  type WorkspaceCorpusManagerOptions,
  type WorkspaceCorpusRequestOptions,
  type WorkspaceCorpusSourceKind,
  type WorkspaceCorpusSyncResult
} from "./corpusTransportAndExcerpts.ts"

export class WorkspaceCorpusManager {
  private readonly sessionId: string
  private worktreePath: string
  private corpusId: string
  private readonly defaultFetchImpl: typeof fetch | undefined
  private readonly runtimeAdapter: ProviderRuntimeAdapter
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
    this.runtimeAdapter = options.runtimeAdapter ?? LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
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
    const adapter = effectiveOptions.runtimeAdapter ?? this.runtimeAdapter
    const checkedLegacyUrl = assertFinalRouteUrlSafe(legacyUrl, {
      requireStrictLoopback: true,
      runtimeAdapter: adapter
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
    const adapter = options?.runtimeAdapter ?? this.runtimeAdapter
    const effectiveOptions: WorkspaceCorpusRequestOptions = {
      ...options,
      fetchImpl: options?.fetchImpl ?? this.defaultFetchImpl,
      runtimeAdapter: adapter
    }
    const resolved = resolveSafeWorkspaceCorpusEndpoint(rawBaseUrl, {
      explicitExternalCorpusCapability: effectiveOptions.explicitExternalCorpusCapability,
      runtimeAdapter: adapter
    })
    if (this.disposed) {
      return { status: "empty", corpusId }
    }
    const originKey = adapter.normalizePsionicProbeCacheKey(resolved.basePrefix)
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
      this.disposed || this.corpusId !== corpusId || this.invalidationGeneration !== syncGeneration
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
          timeoutMs: 1_500,
          runtimeAdapter: adapter
        })
        if (compRes.status === "ok" && compRes.response.removed) {
          inFlightEntry.compensatedRemoved = true
        }
      } catch {
        // Ignore stale compensation failure.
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
          if (adapter.isCloudEndpointBlockedError(err)) throw err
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
            if (adapter.isCloudEndpointBlockedError(err)) throw err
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
      fetchImpl: options?.fetchImpl ?? this.defaultFetchImpl,
      runtimeAdapter: options?.runtimeAdapter ?? this.runtimeAdapter
    })
    return res.status === "ok" ? res.response : undefined
  }

  async removeFromEndpoint(
    rawBaseUrl: string,
    corpusId: string = this.corpusId,
    options?: WorkspaceCorpusRequestOptions
  ): Promise<boolean> {
    const adapter = options?.runtimeAdapter ?? this.runtimeAdapter
    const resolved = resolveSafeWorkspaceCorpusEndpoint(rawBaseUrl, {
      explicitExternalCorpusCapability: options?.explicitExternalCorpusCapability,
      runtimeAdapter: adapter
    })
    const originKey = adapter.normalizePsionicProbeCacheKey(resolved.basePrefix)
    const runRemove = async (): Promise<boolean> => {
      try {
        const res = await requestWorkspaceCorpusRemove(rawBaseUrl, corpusId, {
          ...options,
          fetchImpl: options?.fetchImpl ?? this.defaultFetchImpl,
          timeoutMs: options?.timeoutMs ?? 1_500,
          runtimeAdapter: adapter
        })
        this.activeByOrigin.get(originKey)?.corpusIds.delete(corpusId)
        this.lastSyncedDigestByTarget.delete(`${originKey}|${corpusId}`)
        return res.status === "ok" && res.response.removed
      } catch (err) {
        if (adapter.isCloudEndpointBlockedError(err)) throw err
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
    const adapter = overrideOptions?.runtimeAdapter ?? this.runtimeAdapter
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
          signal: overrideOptions?.signal,
          runtimeAdapter: adapter
        })
          .then((r) => r.status === "ok" && r.response.removed)
          .catch(() => false)
      )
    }
    const removedFromSnapshot =
      tasks.length === 0 ? 0 : (await Promise.all(tasks)).filter(Boolean).length
    return compensatedCount + removedFromSnapshot
  }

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

  switchWorktree(
    nextWorktreePath: string,
    options?: WorkspaceCorpusRequestOptions
  ): {
    readonly previousCorpusId: string
    readonly nextCorpusId: string
    readonly removal: Promise<number>
  } {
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

export function bindWorkspaceCorpusRuntime(adapter: ProviderRuntimeAdapter) {
  class BoundWorkspaceCorpusManager extends WorkspaceCorpusManager {
    constructor(options: WorkspaceCorpusManagerOptions) {
      super({ ...options, runtimeAdapter: options.runtimeAdapter ?? adapter })
    }
  }
  return Object.freeze({
    WorkspaceCorpusManager: BoundWorkspaceCorpusManager,
    hasProbedExternalCorpusCapability: (rawUrl: string) =>
      hasProbedExternalCorpusCapability(rawUrl, adapter),
    resolveSafeWorkspaceCorpusEndpoint: (rawUrl: string, options?: CorpusEndpointGuardOptions) =>
      resolveSafeWorkspaceCorpusEndpoint(rawUrl, {
        ...options,
        runtimeAdapter: options?.runtimeAdapter ?? adapter
      }),
    assertFinalRouteUrlSafe: (routeUrl: string, options?: CorpusEndpointGuardOptions) =>
      assertFinalRouteUrlSafe(routeUrl, {
        ...options,
        runtimeAdapter: options?.runtimeAdapter ?? adapter
      }),
    requestWorkspaceCorpusAdd: (
      rawBaseUrl: string,
      payload: PackedCorpusAddPayload,
      options?: WorkspaceCorpusRequestOptions
    ) =>
      requestWorkspaceCorpusAdd(rawBaseUrl, payload, {
        ...options,
        runtimeAdapter: options?.runtimeAdapter ?? adapter
      }),
    requestWorkspaceCorpusRemove: (
      rawBaseUrl: string,
      corpusId: string,
      options?: WorkspaceCorpusRequestOptions
    ) =>
      requestWorkspaceCorpusRemove(rawBaseUrl, corpusId, {
        ...options,
        runtimeAdapter: options?.runtimeAdapter ?? adapter
      }),
    requestWorkspaceCorpusList: (rawBaseUrl: string, options?: WorkspaceCorpusRequestOptions) =>
      requestWorkspaceCorpusList(rawBaseUrl, {
        ...options,
        runtimeAdapter: options?.runtimeAdapter ?? adapter
      })
  })
}
