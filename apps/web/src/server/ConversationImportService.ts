/**
 * Server-side ATIF & Multi-Harness Conversation Importer (#14334).
 *
 * Persists imported conversations directly into Convex (`conversations` +
 * `turnEvents`) via `SessionEventStore` so they appear in the account sidebar,
 * hydrate into `SessionSnapshot` via `SessionHub`, and continue seamlessly in
 * OpenAgents Cloud with full `buildRecallHistory` context.
 */
import { Effect } from "effect"
import {
  convertConversationImport,
  type DetectedImportFormat,
  type ImportConversationFormat
} from "@openagentsinc/shared/atif-conversation-import.ts"
import type { AtifTraceSource } from "@openagentsinc/shared/atif-traces.ts"
import type { ConversationSummary } from "@openagentsinc/shared/cloud-wire.ts"
import type { SessionEventStoreApi } from "./SessionEventStore.ts"
import type { TraceArchiveStoreApi } from "./TraceArchiveStore.ts"

export class ConversationImportError {
  readonly _tag = "ConversationImportError"
  readonly message: string
  readonly status: number
  readonly code: string
  readonly rule?: string | undefined

  constructor(message: string, status = 400, code = "import_failed", rule?: string) {
    this.message = message
    this.status = status
    this.code = code
    if (rule !== undefined) this.rule = rule
  }
}

export interface ImportConversationInput {
  readonly content: string
  readonly format?: ImportConversationFormat | undefined
  readonly source?: string | undefined
  readonly title?: string | undefined
  readonly projectId?: string | undefined
  readonly teamId?: string | undefined
  readonly workspace?: string | undefined
  readonly model?: string | undefined
  readonly redact?: boolean | undefined
  readonly archiveTrace?: boolean | undefined
  readonly existingTraceId?: string | undefined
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
}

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

    const created = yield* deps.store
      .createConversation(accountId, {
        title: plan.title,
        workspace: plan.workspace,
        sourceDevice: `import:${plan.source}`,
        executionTarget: "cloud",
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.teamId ? { teamId: input.teamId } : {})
      })
      .pipe(
        Effect.mapError(
          (e) => new ConversationImportError(e.message, e.status, "conversation_create_failed")
        )
      )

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

    let traceId = input.existingTraceId
    if (traceId === undefined && input.archiveTrace !== false && deps.traceStore !== undefined) {
      const archived = yield* deps.traceStore
        .ingestTrace(accountId, {
          rawAtif: plan.canonicalAtifJsonl,
          source: plan.source,
          title: plan.title,
          ...(input.projectId ? { project: input.projectId } : {}),
          tags: ["imported-conversation"]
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

export interface ImportFromTraceOverrides {
  readonly title?: string | undefined
  readonly projectId?: string | undefined
  readonly teamId?: string | undefined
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
    return yield* importConversationFromRaw(deps, accountId, {
      content: found.rawAtif,
      format: "atif_jsonl",
      source: found.trace.sourceHarness,
      title: overrides.title ?? found.trace.title,
      workspace: overrides.workspace ?? found.trace.cwd,
      model: overrides.model ?? found.trace.modelNames[0],
      ...(overrides.projectId ? { projectId: overrides.projectId } : {}),
      ...(overrides.teamId ? { teamId: overrides.teamId } : {}),
      // Archived traces were already validated/redacted on upload; keep fail-closed scan active.
      redact: false,
      archiveTrace: false,
      existingTraceId: found.trace.id
    })
  })
