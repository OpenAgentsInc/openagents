/**
 * Server-side ATIF & Multi-Harness Conversation Importer (#14334, #14512, #14513, #14514).
 *
 * Persists imported conversations into `SessionEventStore` (using chunked batch
 * mutations with KMS/CMEK `oa_v2:` encryption and granular Team ACLs) and archives
 * canonical ATIF-v1.8 traces into `TraceArchiveStore` under the resolved team scope.
 */
import { gunzipSync } from "node:zlib"
import { Data, Effect } from "effect"
import {
  convertConversationImport,
  type DetectedImportFormat,
  type ImportConversationFormat
} from "@openagentsinc/shared/atif-conversation-import.ts"
import type { AtifTraceSource } from "@openagentsinc/shared/atif-traces.ts"
import type {
  ConversationAccess,
  ConversationSummary
} from "@openagentsinc/shared/cloud-wire.ts"
import type { SessionEventStoreApi } from "./SessionEventStore.ts"
import type { TeamProjectStoreApi } from "./TeamProjectStore.ts"
import type { TraceArchiveStoreApi } from "./TraceArchiveStore.ts"

export class ConversationImportError extends Data.TaggedError("ConversationImportError")<{
  readonly message: string
  readonly status: number
  readonly code: string
  readonly rule?: string | undefined
}> {
  constructor(message: string, status = 400, code = "import_failed", rule?: string) {
    super({ message, status, code, ...(rule !== undefined ? { rule } : {}) })
  }
}

export interface ImportConversationInput {
  readonly content: string
  readonly format?: ImportConversationFormat | undefined
  readonly source?: string | undefined
  readonly title?: string | undefined
  readonly projectId?: string | undefined
  readonly teamId?: string | undefined
  readonly access?: ConversationAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly workspace?: string | undefined
  readonly model?: string | undefined
  readonly redact?: boolean | undefined
  readonly archiveTrace?: boolean | undefined
  readonly existingTraceId?: string | undefined
}

export interface ImportConversationDryRunResult {
  readonly dryRun: true
  readonly title: string
  readonly detectedFormat: DetectedImportFormat
  readonly source: AtifTraceSource
  readonly model: string
  readonly workspace: string
  readonly importedTurns: number
  readonly importedMessages: number
  readonly importedEvents: number
  readonly byteLength: number
  readonly artifactSha256: string
  readonly stepsDigest: string
  readonly redacted: boolean
}

export interface ImportConversationResult {
  readonly conversation: ConversationSummary
  readonly importedTurns: number
  readonly importedMessages: number
  readonly importedEvents: number
  readonly detectedFormat: DetectedImportFormat
  readonly source: AtifTraceSource
  readonly artifactSha256: string
  readonly stepsDigest: string
  readonly redacted: boolean
  readonly traceId?: string | undefined
}

export interface ImportConversationDeps {
  readonly store: SessionEventStoreApi
  readonly traceStore?: TraceArchiveStoreApi | undefined
  readonly teamProjectStore?: TeamProjectStoreApi | null | undefined
}

export const previewConversationImportOnServer = (
  input: ImportConversationInput
): Effect.Effect<ImportConversationDryRunResult, ConversationImportError> =>
  Effect.gen(function*() {
    const converted = convertConversationImport(input.content, {
      format: input.format,
      source: input.source,
      title: input.title,
      workspace: input.workspace,
      model: input.model,
      redact: input.redact
    })
    if (!converted.ok) {
      return yield* Effect.fail(
        new ConversationImportError(
          converted.message,
          converted.status,
          converted.code,
          converted.rule
        )
      )
    }
    const { plan } = converted
    return {
      dryRun: true as const,
      title: plan.title,
      detectedFormat: plan.detectedFormat,
      source: plan.source,
      model: plan.model,
      workspace: plan.workspace,
      importedTurns: plan.importedTurns,
      importedMessages: plan.importedMessages,
      importedEvents: plan.events.length,
      byteLength: plan.byteLength,
      artifactSha256: plan.artifactSha256,
      stepsDigest: plan.stepsDigest,
      redacted: plan.redacted
    }
  })

export const validateImportTargetScope = (
  teamProjectStore: TeamProjectStoreApi | null | undefined,
  accountId: string,
  scope: {
    readonly teamId?: string | undefined
    readonly projectId?: string | undefined
  }
): Effect.Effect<
  {
    readonly effectiveTeamId?: string | undefined
    readonly effectiveProjectId?: string | undefined
  },
  ConversationImportError
> =>
  Effect.gen(function*() {
    let effectiveTeamId = scope.teamId?.trim() || undefined
    const effectiveProjectId = scope.projectId?.trim() || undefined
    if (teamProjectStore && (effectiveTeamId || effectiveProjectId)) {
      if (effectiveProjectId) {
        const proj = yield* teamProjectStore
          .getProject(accountId, effectiveProjectId)
          .pipe(
            Effect.mapError(
              (e) => new ConversationImportError(e.message, e.status, "project_lookup_failed")
            )
          )
        if (!proj) {
          return yield* Effect.fail(
            new ConversationImportError(
              "Project not found or you do not have access to it.",
              403,
              "forbidden"
            )
          )
        }
        if (proj.teamId && proj.teamId.trim().length > 0) {
          if (effectiveTeamId && effectiveTeamId !== proj.teamId) {
            return yield* Effect.fail(
              new ConversationImportError(
                "Project does not belong to the specified team.",
                400,
                "team_project_mismatch"
              )
            )
          }
          effectiveTeamId = proj.teamId.trim()
        }
      }
      if (effectiveTeamId) {
        const team = yield* teamProjectStore
          .getTeam(accountId, effectiveTeamId)
          .pipe(
            Effect.mapError(
              (e) => new ConversationImportError(e.message, e.status, "team_lookup_failed")
            )
          )
        if (!team) {
          return yield* Effect.fail(
            new ConversationImportError(
              "You are not a member of the target team.",
              403,
              "forbidden"
            )
          )
        }
      }
    }
    return {
      ...(effectiveTeamId !== undefined ? { effectiveTeamId } : {}),
      ...(effectiveProjectId !== undefined ? { effectiveProjectId } : {})
    }
  })

export const importConversationFromRaw = (
  deps: ImportConversationDeps,
  accountId: string,
  input: ImportConversationInput
): Effect.Effect<ImportConversationResult, ConversationImportError> =>
  Effect.gen(function*() {
    const converted = convertConversationImport(input.content, {
      format: input.format,
      source: input.source,
      title: input.title,
      workspace: input.workspace,
      model: input.model,
      redact: input.redact
    })

    if (!converted.ok) {
      return yield* Effect.fail(
        new ConversationImportError(
          converted.message,
          converted.status,
          converted.code,
          converted.rule
        )
      )
    }

    const { plan } = converted
    const { effectiveTeamId, effectiveProjectId } = yield* validateImportTargetScope(
      deps.teamProjectStore,
      accountId,
      {
        teamId: input.teamId,
        projectId: input.projectId
      }
    )

    const created = yield* deps.store
      .createConversation(accountId, {
        title: plan.title,
        workspace: plan.workspace,
        sourceDevice: `import:${plan.source}`,
        executionTarget: "cloud",
        ...(effectiveProjectId !== undefined ? { projectId: effectiveProjectId } : {}),
        ...(effectiveTeamId !== undefined ? { teamId: effectiveTeamId } : {}),
        ...(input.access !== undefined ? { access: input.access } : {}),
        ...(input.memberAccountIds !== undefined
          ? { memberAccountIds: [...input.memberAccountIds] }
          : {})
      })
      .pipe(
        Effect.mapError(
          (e) => new ConversationImportError(e.message, e.status, "conversation_create_failed")
        )
      )

    if (deps.store.appendEventsBatch !== undefined) {
      yield* deps.store
        .appendEventsBatch(
          accountId,
          created.id,
          plan.events.map((ev) => ({
            turn: ev.turn,
            event: {
              kind: ev.kind,
              text: ev.text,
              toolId: ev.toolId,
              toolName: ev.toolName,
              toolArgs: ev.toolArgs,
              diff: ev.diff,
              failed: ev.failed,
              approvalStatus: ev.approvalStatus,
              usage: ev.usage,
              stopReason: ev.stopReason,
              createdAtMs: ev.createdAtMs
            },
            compute: ev.compute,
            model: ev.model,
            costMsat: ev.costMsat,
            sourceDevice: ev.sourceDevice,
            workspace: ev.workspace
          })),
          {
            workspace: plan.workspace,
            sourceDevice: `import:${plan.source}`
          }
        )
        .pipe(
          Effect.mapError(
            (e) => new ConversationImportError(e.message, e.status, "event_append_failed")
          )
        )
    } else {
      for (const ev of plan.events) {
        yield* deps.store
          .appendEvent(accountId, {
            conversation: created.id,
            turn: ev.turn,
            event: {
              kind: ev.kind,
              text: ev.text,
              toolId: ev.toolId,
              toolName: ev.toolName,
              toolArgs: ev.toolArgs,
              diff: ev.diff,
              failed: ev.failed,
              approvalStatus: ev.approvalStatus,
              usage: ev.usage,
              stopReason: ev.stopReason,
              createdAtMs: ev.createdAtMs
            },
            compute: ev.compute,
            model: ev.model,
            costMsat: ev.costMsat,
            sourceDevice: ev.sourceDevice,
            workspace: ev.workspace
          })
          .pipe(
            Effect.mapError(
              (e) => new ConversationImportError(e.message, e.status, "event_append_failed")
            )
          )
      }
    }

    const resolvedTraceTeamId = created.teamId ?? effectiveTeamId
    const mergedTags = Array.from(
      new Set(["imported-conversation", ...(input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean)])
    )

    let traceId = input.existingTraceId
    if (traceId === undefined && input.archiveTrace !== false && deps.traceStore !== undefined) {
      const archived = yield* deps.traceStore
        .ingestTrace(accountId, {
          rawAtif: plan.canonicalAtifJsonl,
          source: plan.source,
          title: plan.title,
          ...(effectiveProjectId ? { project: effectiveProjectId } : {}),
          ...(resolvedTraceTeamId ? { teamId: resolvedTraceTeamId } : {}),
          ...(input.access !== undefined ? { access: input.access } : {}),
          ...(input.memberAccountIds !== undefined
            ? { memberAccountIds: input.memberAccountIds }
            : {}),
          tags: mergedTags
        })
        .pipe(Effect.orElseSucceed(() => null))
      if (archived !== null) {
        traceId = archived.trace.id
      }
    }

    const updated = yield* deps.store
      .getConversation(accountId, created.id)
      .pipe(Effect.orElseSucceed(() => created))

    return {
      conversation: updated ?? created,
      importedTurns: plan.importedTurns,
      importedMessages: plan.importedMessages,
      importedEvents: plan.events.length,
      detectedFormat: plan.detectedFormat,
      source: plan.source,
      artifactSha256: plan.artifactSha256,
      stepsDigest: plan.stepsDigest,
      redacted: plan.redacted,
      ...(traceId !== undefined ? { traceId } : {})
    }
  })

export interface ImportConversationsBatchOutcomeItem {
  readonly index: number
  readonly ok: boolean
  readonly result?: ImportConversationResult | ImportConversationDryRunResult | undefined
  readonly error?: { readonly code: string; readonly status: number; readonly message: string } | undefined
}

/** Largest transcript we accept after gunzip (guards against compression bombs). */
export const MAX_DECODED_IMPORT_CONTENT_BYTES = 64 * 1024 * 1024

/**
 * Decodes `content` sent with `contentEncoding: "gzip+base64"`. Hosted request
 * bodies are capped near 4.5 MB, and coding-agent JSONL compresses about 10x,
 * so agents gzip large sessions before upload. Plain content passes through.
 */
export const decodeImportContent = (
  content: string,
  contentEncoding: "identity" | "gzip+base64" | undefined
): Effect.Effect<string, ConversationImportError> =>
  contentEncoding !== "gzip+base64"
    ? Buffer.byteLength(content, "utf8") > MAX_DECODED_IMPORT_CONTENT_BYTES
      ? Effect.fail(
          new ConversationImportError(
            `Transcript is larger than ${MAX_DECODED_IMPORT_CONTENT_BYTES / (1024 * 1024)} MB.`,
            413,
            "content_too_large"
          )
        )
      : Effect.succeed(content)
    : Effect.try({
        try: () =>
          gunzipSync(Buffer.from(content, "base64"), {
            maxOutputLength: MAX_DECODED_IMPORT_CONTENT_BYTES
          }).toString("utf8"),
        catch: (e) =>
          e instanceof RangeError || (e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE"
            ? new ConversationImportError(
                `Transcript is larger than ${MAX_DECODED_IMPORT_CONTENT_BYTES / (1024 * 1024)} MB after decompression.`,
                413,
                "content_too_large"
              )
            : new ConversationImportError(
                "content is not valid gzip+base64.",
                400,
                "invalid_content_encoding"
              )
      })

export const importConversationsBatch = (
  deps: ImportConversationDeps,
  accountId: string,
  items: ReadonlyArray<ImportConversationInput>,
  opts?: { readonly dryRun?: boolean | undefined }
): Effect.Effect<
  {
    readonly dryRun: boolean
    readonly total: number
    readonly succeeded: number
    readonly failed: number
    readonly items: ReadonlyArray<ImportConversationsBatchOutcomeItem>
  },
  ConversationImportError
> =>
  Effect.gen(function*() {
    if (items.length === 0 || items.length > 25) {
      return yield* Effect.fail(
        new ConversationImportError(
          "Batch import must contain between 1 and 25 conversations.",
          400,
          "invalid_batch_size"
        )
      )
    }
    const dryRun = opts?.dryRun === true
    const results: Array<ImportConversationsBatchOutcomeItem> = []
    let succeeded = 0
    let failed = 0
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]!
      const outcome: ImportConversationsBatchOutcomeItem = dryRun
        ? yield* previewConversationImportOnServer(item).pipe(
            Effect.match({
              onSuccess: (res): ImportConversationsBatchOutcomeItem => ({
                index: i,
                ok: true,
                result: res
              }),
              onFailure: (err): ImportConversationsBatchOutcomeItem => ({
                index: i,
                ok: false,
                error: { code: err.code, status: err.status, message: err.message }
              })
            })
          )
        : yield* importConversationFromRaw(deps, accountId, item).pipe(
            Effect.match({
              onSuccess: (res): ImportConversationsBatchOutcomeItem => ({
                index: i,
                ok: true,
                result: res
              }),
              onFailure: (err): ImportConversationsBatchOutcomeItem => ({
                index: i,
                ok: false,
                error: { code: err.code, status: err.status, message: err.message }
              })
            })
          )
      if (outcome.ok) succeeded += 1
      else failed += 1
      results.push(outcome)
    }
    return {
      dryRun,
      total: items.length,
      succeeded,
      failed,
      items: results
    }
  })

export interface ImportFromTraceOverrides {
  readonly title?: string | undefined
  readonly projectId?: string | undefined
  readonly teamId?: string | undefined
  readonly access?: ConversationAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
  readonly workspace?: string | undefined
  readonly model?: string | undefined
}

export const importConversationFromTraceId = (
  deps: ImportConversationDeps & { readonly traceStore: TraceArchiveStoreApi },
  accountId: string,
  traceId: string,
  overrides: ImportFromTraceOverrides = {}
): Effect.Effect<ImportConversationResult, ConversationImportError> =>
  Effect.gen(function*() {
    const cleanId = traceId.trim()
    if (cleanId.length === 0) {
      return yield* Effect.fail(new ConversationImportError("Invalid trace id", 400, "invalid_trace_id"))
    }
    const found = yield* deps.traceStore
      .getTraceRaw(accountId, cleanId)
      .pipe(
        Effect.mapError((e) => new ConversationImportError(e.message, e.status, e.code))
      )
    if (!found) {
      return yield* Effect.fail(new ConversationImportError("Trace not found", 404, "not_found"))
    }
    const resolvedTeamId = overrides.teamId ?? found.trace.teamId
    const resolvedAccess = overrides.access ?? found.trace.access
    const resolvedMembers = overrides.memberAccountIds ?? found.trace.memberAccountIds
    return yield* importConversationFromRaw(deps, accountId, {
      content: found.rawAtif,
      format: "atif_jsonl",
      source: found.trace.sourceHarness,
      title: overrides.title ?? found.trace.title,
      workspace: overrides.workspace ?? found.trace.cwd,
      model: overrides.model ?? found.trace.modelNames[0],
      ...(overrides.projectId ? { projectId: overrides.projectId } : {}),
      ...(resolvedTeamId ? { teamId: resolvedTeamId } : {}),
      ...(resolvedAccess !== undefined ? { access: resolvedAccess } : {}),
      ...(resolvedMembers !== undefined ? { memberAccountIds: resolvedMembers } : {}),
      // Archived traces were already validated/redacted on upload; keep fail-closed scan active.
      redact: false,
      archiveTrace: false,
      existingTraceId: found.trace.id
    })
  })
