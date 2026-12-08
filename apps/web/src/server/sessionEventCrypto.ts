// Firm reason: 1 (Focused VaultCryptoV2 / Cloud KMS / Team CMEK envelope encryption helpers for SessionEventStore & ProjectWorkspaceStore).
import { Effect } from "effect"
import {
  isComputeValid,
  type CloudSyncEventInput,
  type CloudSyncRequest,
  type EncryptionTierWire
} from "@openagentsinc/shared/cloud-wire.ts"
import type {
  DurableTurnRequest,
  TurnCheckpointSnapshot,
  TurnGitCheckpoint,
  WorkspaceCheckpoint
} from "@openagentsinc/shared/turn-recovery.ts"
import type { EncryptionKeyServiceApi } from "./crypto/EncryptionKeyService.ts"
import {
  isVaultCryptoV2Envelope,
  type VaultCryptoError,
  type VaultTenantScope
} from "./crypto/VaultCryptoV2.ts"
import {
  EventStoreError,
  type AppendEventInput,
  type MemoryAccessResolvers
} from "./sessionEventCompaction.ts"

export interface SessionEventStoreOptions extends MemoryAccessResolvers {
  readonly encryptionService?: EncryptionKeyServiceApi | null | undefined
  readonly encryptAtRest?: boolean | undefined
}

export interface SessionTenantContext {
  readonly accountId: string
  readonly teamId?: string | null | undefined
  readonly encryptionTier?: EncryptionTierWire | string | null | undefined
  readonly ciphertextEnvelope?: string | null | undefined
}

const OA3E_B64_MAGIC_PREFIX = "T0EzRQM" // base64("OA3E\x03...")
const INLINE_DELTA_COALESCE_CAP_BYTES = 120 * 1024

export const mapSessionEventCryptoError = (err: VaultCryptoError): EventStoreError =>
  new EventStoreError(err.message, err.status, {
    code: err.reason,
    cause: err
  })

export const isOpaqueE2eeContext = (ctx?: {
  readonly encryptionTier?: string | null | undefined
  readonly ciphertextEnvelope?: string | null | undefined
}): boolean =>
  ctx?.encryptionTier === "e2ee_pq" ||
  (typeof ctx?.ciphertextEnvelope === "string" && ctx.ciphertextEnvelope.trim().length > 0)

export const isAlreadySealedPayload = (value: string | null | undefined): boolean => {
  if (typeof value !== "string" || value.length === 0) return false
  if (isVaultCryptoV2Envelope(value)) return true
  return (value as string).startsWith(OA3E_B64_MAGIC_PREFIX)
}

const resolveTenantScope = (
  accountId: string,
  teamId?: string | null | undefined
): {
  readonly tenantScope: VaultTenantScope
  readonly tenantId: string
  readonly cleanTeamId?: string | undefined
} => {
  const cleanTeam = typeof teamId === "string" ? teamId.trim() : ""
  if (cleanTeam.length > 0) {
    return { tenantScope: "team", tenantId: cleanTeam, cleanTeamId: cleanTeam }
  }
  return { tenantScope: "account", tenantId: accountId }
}

export const encryptSessionFieldString = (
  opts: SessionEventStoreOptions | undefined,
  params: {
    readonly tableName: "conversations" | "turns" | "turnEvents"
    readonly ctx: SessionTenantContext
    readonly recordId: string
    readonly subPurpose: string
    readonly plaintext: string
  }
): Effect.Effect<{ readonly encrypted: boolean; readonly value: string }, EventStoreError> => {
  const encryptionService = opts?.encryptionService
  if (
    !encryptionService ||
    params.plaintext.length === 0 ||
    isOpaqueE2eeContext(params.ctx) ||
    isAlreadySealedPayload(params.plaintext)
  ) {
    return Effect.succeed({ encrypted: false, value: params.plaintext })
  }
  const tenant = resolveTenantScope(params.ctx.accountId, params.ctx.teamId)
  return encryptionService
    .encryptRecordString({
      tableName: params.tableName,
      tenantScope: tenant.tenantScope,
      tenantId: tenant.tenantId,
      recordId: params.recordId,
      plaintext: params.plaintext,
      subPurpose: params.subPurpose,
      ...(tenant.cleanTeamId ? { teamId: tenant.cleanTeamId } : {}),
      ...(opts?.encryptAtRest !== undefined ? { forceEncrypt: opts.encryptAtRest } : {})
    })
    .pipe(
      Effect.map((res) => ({ encrypted: res.encrypted, value: res.value })),
      Effect.mapError(mapSessionEventCryptoError)
    )
}

export const decryptSessionFieldString = (
  opts: SessionEventStoreOptions | undefined,
  params: {
    readonly tableName: "conversations" | "turns" | "turnEvents"
    readonly ctx: SessionTenantContext
    readonly recordId: string
    readonly subPurpose: string
    readonly stored: string
  }
): Effect.Effect<string, EventStoreError> => {
  if (!isVaultCryptoV2Envelope(params.stored)) {
    return Effect.succeed(params.stored)
  }
  const encryptionService = opts?.encryptionService
  if (!encryptionService) {
    return Effect.fail(
      new EventStoreError(
        `Encrypted ${params.tableName}.${params.subPurpose} requires EncryptionKeyService.`,
        503,
        { code: "kms_unconfigured" }
      )
    )
  }
  const tenant = resolveTenantScope(params.ctx.accountId, params.ctx.teamId)
  return encryptionService
    .decryptRecordString({
      tableName: params.tableName,
      tenantScope: tenant.tenantScope,
      tenantId: tenant.tenantId,
      recordId: params.recordId,
      stored: params.stored,
      subPurpose: params.subPurpose,
      ...(tenant.cleanTeamId ? { teamId: tenant.cleanTeamId } : {})
    })
    .pipe(Effect.mapError(mapSessionEventCryptoError))
}

export const encryptConversationStrings = (
  opts: SessionEventStoreOptions | undefined,
  ctx: SessionTenantContext,
  conversationId: string,
  fields: {
    readonly title?: string | undefined
    readonly triageSummary?: string | null | undefined
    readonly blockedQuestion?: string | null | undefined
  }
): Effect.Effect<
  {
    readonly title?: string | undefined
    readonly triageSummary?: string | null | undefined
    readonly blockedQuestion?: string | null | undefined
    readonly anyEncrypted: boolean
  },
  EventStoreError
> =>
  Effect.gen(function*() {
    let anyEncrypted = false
    let nextTitle = fields.title
    if (typeof fields.title === "string" && fields.title.length > 0) {
      const enc = yield* encryptSessionFieldString(opts, {
        tableName: "conversations",
        ctx,
        recordId: conversationId,
        subPurpose: "title",
        plaintext: fields.title
      })
      nextTitle = enc.value
      if (enc.encrypted) anyEncrypted = true
    }

    let nextTriageSummary = fields.triageSummary
    if (typeof fields.triageSummary === "string" && fields.triageSummary.length > 0) {
      const enc = yield* encryptSessionFieldString(opts, {
        tableName: "conversations",
        ctx,
        recordId: conversationId,
        subPurpose: "triage_summary",
        plaintext: fields.triageSummary
      })
      nextTriageSummary = enc.value
      if (enc.encrypted) anyEncrypted = true
    }

    let nextBlockedQuestion = fields.blockedQuestion
    if (typeof fields.blockedQuestion === "string" && fields.blockedQuestion.length > 0) {
      const enc = yield* encryptSessionFieldString(opts, {
        tableName: "conversations",
        ctx,
        recordId: conversationId,
        subPurpose: "blocked_question",
        plaintext: fields.blockedQuestion
      })
      nextBlockedQuestion = enc.value
      if (enc.encrypted) anyEncrypted = true
    }

    return {
      ...(nextTitle !== undefined ? { title: nextTitle } : {}),
      ...(nextTriageSummary !== undefined ? { triageSummary: nextTriageSummary } : {}),
      ...(nextBlockedQuestion !== undefined ? { blockedQuestion: nextBlockedQuestion } : {}),
      anyEncrypted
    }
  })

export const decryptConversationStrings = (
  opts: SessionEventStoreOptions | undefined,
  ctx: SessionTenantContext,
  conversationId: string,
  fields: {
    readonly title: string
    readonly triageSummary?: string | undefined
    readonly blockedQuestion?: string | undefined
  }
): Effect.Effect<
  {
    readonly title: string
    readonly triageSummary?: string | undefined
    readonly blockedQuestion?: string | undefined
  },
  EventStoreError
> =>
  Effect.gen(function*() {
    const title = yield* decryptSessionFieldString(opts, {
      tableName: "conversations",
      ctx,
      recordId: conversationId,
      subPurpose: "title",
      stored: fields.title
    })
    const triageSummary =
      fields.triageSummary !== undefined
        ? yield* decryptSessionFieldString(opts, {
            tableName: "conversations",
            ctx,
            recordId: conversationId,
            subPurpose: "triage_summary",
            stored: fields.triageSummary
          })
        : undefined
    const blockedQuestion =
      fields.blockedQuestion !== undefined
        ? yield* decryptSessionFieldString(opts, {
            tableName: "conversations",
            ctx,
            recordId: conversationId,
            subPurpose: "blocked_question",
            stored: fields.blockedQuestion
          })
        : undefined
    return {
      title,
      ...(triageSummary !== undefined ? { triageSummary } : {}),
      ...(blockedQuestion !== undefined ? { blockedQuestion } : {})
    }
  })

export const makeTurnEventRecordId = (conversationId: string, turnId: string): string =>
  `${conversationId}:${turnId}`

export const encryptTurnEventStrings = (
  opts: SessionEventStoreOptions | undefined,
  ctx: SessionTenantContext,
  conversationId: string,
  turnId: string,
  fields: {
    readonly text?: string | undefined
    readonly toolArgs?: string | undefined
    readonly diff?: string | undefined
  }
): Effect.Effect<
  {
    readonly text?: string | undefined
    readonly toolArgs?: string | undefined
    readonly diff?: string | undefined
    readonly anyEncrypted: boolean
  },
  EventStoreError
> =>
  Effect.gen(function*() {
    const recordId = makeTurnEventRecordId(conversationId, turnId)
    let anyEncrypted = false

    let nextText = fields.text
    if (typeof fields.text === "string" && fields.text.length > 0) {
      const enc = yield* encryptSessionFieldString(opts, {
        tableName: "turnEvents",
        ctx,
        recordId,
        subPurpose: "text",
        plaintext: fields.text
      })
      nextText = enc.value
      if (enc.encrypted) anyEncrypted = true
    }

    let nextToolArgs = fields.toolArgs
    if (typeof fields.toolArgs === "string" && fields.toolArgs.length > 0) {
      const enc = yield* encryptSessionFieldString(opts, {
        tableName: "turnEvents",
        ctx,
        recordId,
        subPurpose: "tool_args",
        plaintext: fields.toolArgs
      })
      nextToolArgs = enc.value
      if (enc.encrypted) anyEncrypted = true
    }

    let nextDiff = fields.diff
    if (typeof fields.diff === "string" && fields.diff.length > 0) {
      const enc = yield* encryptSessionFieldString(opts, {
        tableName: "turnEvents",
        ctx,
        recordId,
        subPurpose: "diff",
        plaintext: fields.diff
      })
      nextDiff = enc.value
      if (enc.encrypted) anyEncrypted = true
    }

    return {
      ...(nextText !== undefined ? { text: nextText } : {}),
      ...(nextToolArgs !== undefined ? { toolArgs: nextToolArgs } : {}),
      ...(nextDiff !== undefined ? { diff: nextDiff } : {}),
      anyEncrypted
    }
  })

export const decryptTurnEventStrings = (
  opts: SessionEventStoreOptions | undefined,
  ctx: SessionTenantContext,
  conversationId: string,
  turnId: string,
  fields: {
    readonly text: string
    readonly toolArgs: string
    readonly diff: string
  }
): Effect.Effect<
  {
    readonly text: string
    readonly toolArgs: string
    readonly diff: string
  },
  EventStoreError
> => {
  if (
    !isVaultCryptoV2Envelope(fields.text) &&
    !isVaultCryptoV2Envelope(fields.toolArgs) &&
    !isVaultCryptoV2Envelope(fields.diff)
  ) {
    return Effect.succeed(fields)
  }
  const recordId = makeTurnEventRecordId(conversationId, turnId)
  return Effect.gen(function*() {
    const text = yield* decryptSessionFieldString(opts, {
      tableName: "turnEvents",
      ctx,
      recordId,
      subPurpose: "text",
      stored: fields.text
    })
    const toolArgs = yield* decryptSessionFieldString(opts, {
      tableName: "turnEvents",
      ctx,
      recordId,
      subPurpose: "tool_args",
      stored: fields.toolArgs
    })
    const diff = yield* decryptSessionFieldString(opts, {
      tableName: "turnEvents",
      ctx,
      recordId,
      subPurpose: "diff",
      stored: fields.diff
    })
    return { text, toolArgs, diff }
  })
}

export const encryptDurableTurnRequest = (
  opts: SessionEventStoreOptions | undefined,
  ctx: SessionTenantContext,
  turnId: string,
  request: DurableTurnRequest,
  workspaceFallback: string
): Effect.Effect<
  {
    readonly encrypted: boolean
    readonly request: DurableTurnRequest
    readonly workspace: string
  },
  EventStoreError
> =>
  Effect.gen(function*() {
    if (
      !opts?.encryptionService ||
      isOpaqueE2eeContext(ctx) ||
      isAlreadySealedPayload(request.task)
    ) {
      return { encrypted: false, request, workspace: workspaceFallback }
    }
    const serialized = JSON.stringify(request)
    const enc = yield* encryptSessionFieldString(opts, {
      tableName: "turns",
      ctx,
      recordId: turnId,
      subPurpose: "request_json",
      plaintext: serialized
    })
    if (!enc.encrypted) {
      return { encrypted: false, request, workspace: workspaceFallback }
    }
    const wsEnc =
      workspaceFallback.length > 0
        ? yield* encryptSessionFieldString(opts, {
            tableName: "turns",
            ctx,
            recordId: turnId,
            subPurpose: "workspace",
            plaintext: workspaceFallback
          })
        : { encrypted: false, value: "" }

    return {
      encrypted: true,
      request: {
        task: enc.value,
        cwd: "",
        ...(request.gated !== undefined ? { gated: request.gated } : {}),
        ...(request.local !== undefined ? { local: request.local } : {}),
        ...(request.model !== undefined ? { model: request.model } : {}),
        ...(request.effort !== undefined ? { effort: request.effort } : {}),
        ...(request.mode !== undefined ? { mode: request.mode } : {}),
        ...(request.environmentId !== undefined ? { environmentId: request.environmentId } : {}),
        ...(request.providerAccountId !== undefined
          ? { providerAccountId: request.providerAccountId }
          : {}),
        ...(request.harness !== undefined ? { harness: request.harness } : {})
      },
      workspace: wsEnc.value
    }
  })

export const decryptDurableTurnRequest = (
  opts: SessionEventStoreOptions | undefined,
  ctx: SessionTenantContext,
  turnId: string,
  storedRequest: DurableTurnRequest,
  storedWorkspace: string
): Effect.Effect<
  { readonly request: DurableTurnRequest; readonly workspace: string },
  EventStoreError
> => {
  const reqEncrypted = isVaultCryptoV2Envelope(storedRequest.task)
  const wsEncrypted = isVaultCryptoV2Envelope(storedWorkspace)
  if (!reqEncrypted && !wsEncrypted) {
    return Effect.succeed({ request: storedRequest, workspace: storedWorkspace })
  }
  return Effect.gen(function*() {
    let request = storedRequest
    if (reqEncrypted) {
      const rawJson = yield* decryptSessionFieldString(opts, {
        tableName: "turns",
        ctx,
        recordId: turnId,
        subPurpose: "request_json",
        stored: storedRequest.task
      })
      try {
        const parsed = JSON.parse(rawJson) as Partial<DurableTurnRequest>
        if (parsed && typeof parsed === "object" && typeof parsed.task === "string") {
          request = {
            ...storedRequest,
            ...(parsed as DurableTurnRequest)
          }
        } else {
          request = { ...storedRequest, task: rawJson }
        }
      } catch {
        request = { ...storedRequest, task: rawJson }
      }
    }
    const workspace = wsEncrypted
      ? yield* decryptSessionFieldString(opts, {
          tableName: "turns",
          ctx,
          recordId: turnId,
          subPurpose: "workspace",
          stored: storedWorkspace
        })
      : storedWorkspace || request.cwd
    return { request, workspace }
  })
}

export const encryptWorkspaceCheckpointPayload = (
  opts: SessionEventStoreOptions | undefined,
  ctx: SessionTenantContext,
  turnId: string,
  checkpoint: WorkspaceCheckpoint
): Effect.Effect<{ readonly encrypted: boolean; readonly checkpoint: WorkspaceCheckpoint }, EventStoreError> =>
  Effect.gen(function*() {
    if (
      !opts?.encryptionService ||
      isOpaqueE2eeContext(ctx) ||
      (checkpoint.repos.length === 1 && isVaultCryptoV2Envelope(checkpoint.repos[0]?.patch))
    ) {
      return { encrypted: false, checkpoint }
    }
    const enc = yield* encryptSessionFieldString(opts, {
      tableName: "turns",
      ctx,
      recordId: turnId,
      subPurpose: "snapshot_workspace",
      plaintext: JSON.stringify(checkpoint)
    })
    if (!enc.encrypted) {
      return { encrypted: false, checkpoint }
    }
    return {
      encrypted: true,
      checkpoint: {
        version: 1,
        capturedAtMs: checkpoint.capturedAtMs,
        reason: checkpoint.reason,
        repos: [
          {
            dir: "",
            branch: "",
            headSha: "",
            patch: enc.value,
            untrackedFiles: []
          }
        ]
      }
    }
  })

export const encryptTurnGitCheckpointPayload = (
  opts: SessionEventStoreOptions | undefined,
  ctx: SessionTenantContext,
  turnId: string,
  checkpointRef: string,
  gitCheckpoint: TurnGitCheckpoint
): Effect.Effect<
  { readonly encrypted: boolean; readonly gitCheckpoint: TurnGitCheckpoint },
  EventStoreError
> =>
  Effect.gen(function*() {
    if (
      !opts?.encryptionService ||
      isOpaqueE2eeContext(ctx) ||
      isVaultCryptoV2Envelope(gitCheckpoint.error)
    ) {
      return { encrypted: false, gitCheckpoint }
    }
    const enc = yield* encryptSessionFieldString(opts, {
      tableName: "turns",
      ctx,
      recordId: turnId,
      subPurpose: "snapshot_git_checkpoint",
      plaintext: JSON.stringify(gitCheckpoint)
    })
    if (!enc.encrypted) {
      return { encrypted: false, gitCheckpoint }
    }
    return {
      encrypted: true,
      gitCheckpoint: {
        ref: checkpointRef,
        capturedAtMs: gitCheckpoint.capturedAtMs,
        status: gitCheckpoint.status,
        source: gitCheckpoint.source,
        repos: [],
        error: enc.value
      }
    }
  })

export const decryptTurnSnapshotPayload = (
  opts: SessionEventStoreOptions | undefined,
  ctx: SessionTenantContext,
  turnId: string,
  snapshot: TurnCheckpointSnapshot
): Effect.Effect<TurnCheckpointSnapshot, EventStoreError> => {
  const wsPatch =
    snapshot.workspace && snapshot.workspace.repos.length === 1
      ? snapshot.workspace.repos[0]?.patch
      : undefined
  const wsEncrypted = isVaultCryptoV2Envelope(wsPatch)
  const gitEncrypted = isVaultCryptoV2Envelope(snapshot.gitCheckpoint?.error)
  const reasonEncrypted = isVaultCryptoV2Envelope(snapshot.lastResumeReason)

  if (!wsEncrypted && !gitEncrypted && !reasonEncrypted) {
    return Effect.succeed(snapshot)
  }

  return Effect.gen(function*() {
    let workspace = snapshot.workspace
    if (wsEncrypted && wsPatch) {
      const rawWs = yield* decryptSessionFieldString(opts, {
        tableName: "turns",
        ctx,
        recordId: turnId,
        subPurpose: "snapshot_workspace",
        stored: wsPatch
      })
      workspace = JSON.parse(rawWs) as WorkspaceCheckpoint
    }

    let gitCheckpoint = snapshot.gitCheckpoint
    if (gitEncrypted && snapshot.gitCheckpoint?.error) {
      const rawGit = yield* decryptSessionFieldString(opts, {
        tableName: "turns",
        ctx,
        recordId: turnId,
        subPurpose: "snapshot_git_checkpoint",
        stored: snapshot.gitCheckpoint.error
      })
      const parsedGit = JSON.parse(rawGit) as TurnGitCheckpoint
      gitCheckpoint = {
        ...parsedGit,
        status:
          snapshot.gitCheckpoint.status === "stale" ? "stale" : parsedGit.status
      }
    }

    const lastResumeReason =
      reasonEncrypted && snapshot.lastResumeReason
        ? yield* decryptSessionFieldString(opts, {
            tableName: "turns",
            ctx,
            recordId: turnId,
            subPurpose: "snapshot_resume_reason",
            stored: snapshot.lastResumeReason
          })
        : snapshot.lastResumeReason

    return {
      resumeAttempts: snapshot.resumeAttempts,
      ...(snapshot.lastResumeAtMs !== undefined ? { lastResumeAtMs: snapshot.lastResumeAtMs } : {}),
      ...(lastResumeReason !== undefined ? { lastResumeReason } : {}),
      ...(workspace !== undefined ? { workspace } : {}),
      ...(gitCheckpoint !== undefined ? { gitCheckpoint } : {})
    }
  })
}

export const prepareSyncRequestEventsForEncryption = (
  opts: SessionEventStoreOptions | undefined,
  ctx: SessionTenantContext,
  conversationId: string,
  turnId: string,
  req: CloudSyncRequest
): Effect.Effect<
  {
    readonly title?: string | undefined
    readonly userText?: string | undefined
    readonly output?: string | undefined
    readonly error?: string | undefined
    readonly events?: ReadonlyArray<CloudSyncEventInput> | undefined
    readonly anyEncrypted: boolean
  },
  EventStoreError
> =>
  Effect.gen(function*() {
    if (!opts?.encryptionService || isOpaqueE2eeContext(ctx)) {
      return {
        ...(req.title !== undefined ? { title: req.title } : {}),
        ...(req.userText !== undefined ? { userText: req.userText } : {}),
        ...(req.output !== undefined ? { output: req.output } : {}),
        ...(req.error !== undefined ? { error: req.error } : {}),
        ...(req.events !== undefined ? { events: req.events } : {}),
        anyEncrypted: false
      }
    }

    let anyEncrypted = false
    let nextTitle = req.title
    if (typeof req.title === "string" && req.title.length > 0) {
      const encTitle = yield* encryptSessionFieldString(opts, {
        tableName: "conversations",
        ctx,
        recordId: conversationId,
        subPurpose: "title",
        plaintext: req.title
      })
      nextTitle = encTitle.value
      if (encTitle.encrypted) anyEncrypted = true
    }

    // Build materialized event list so top-level userText / output / error never bypass AEAD encryption
    const sourceEvents: Array<CloudSyncEventInput> = []
    if (req.events && req.events.length > 0) {
      if (req.userText && req.userText.length > 0) {
        sourceEvents.push({ kind: "user_message", text: req.userText })
      }
      for (const ev of req.events) {
        const isOpaqueEv = isOpaqueE2eeContext({
          encryptionTier: ev.encryptionTier,
          ciphertextEnvelope: ev.ciphertextEnvelope
        })
        const prev = sourceEvents[sourceEvents.length - 1]
        if (
          !isOpaqueEv &&
          (ev.kind === "text_delta" || ev.kind === "thinking_delta") &&
          prev !== undefined &&
          prev.kind === ev.kind &&
          prev.ciphertextEnvelope === undefined &&
          (prev.costMsat ?? 0) === (ev.costMsat ?? 0) &&
          !prev.diff &&
          !ev.diff &&
          Buffer.byteLength(prev.text ?? "", "utf8") + Buffer.byteLength(ev.text ?? "", "utf8") <=
            INLINE_DELTA_COALESCE_CAP_BYTES
        ) {
          sourceEvents[sourceEvents.length - 1] = {
            ...prev,
            text: `${prev.text ?? ""}${ev.text ?? ""}`
          }
          continue
        }
        sourceEvents.push(ev)
      }
      if (
        req.output &&
        req.output.length > 0 &&
        !req.events.some((e) => e.kind === "completed")
      ) {
        sourceEvents.push({
          kind: "completed",
          text: req.output,
          ...(req.stopReason !== undefined ? { stopReason: req.stopReason } : {})
        })
      }
    } else if (turnId.length > 0) {
      if (req.userText && req.userText.length > 0) {
        sourceEvents.push({ kind: "user_message", text: req.userText })
      }
      if (req.error && req.error.length > 0) {
        sourceEvents.push({
          kind: "failed",
          text: req.error,
          failed: true,
          ...(req.stopReason !== undefined ? { stopReason: req.stopReason } : {})
        })
      } else if (req.output !== undefined) {
        sourceEvents.push({
          kind: "completed",
          text: req.output,
          ...(req.stopReason !== undefined ? { stopReason: req.stopReason } : {})
        })
      }
    }

    const encryptedEvents: Array<CloudSyncEventInput> = []
    for (const ev of sourceEvents) {
      const evCtx: SessionTenantContext = {
        ...ctx,
        encryptionTier: ev.encryptionTier ?? ctx.encryptionTier,
        ciphertextEnvelope: ev.ciphertextEnvelope ?? ctx.ciphertextEnvelope
      }
      const encEv = yield* encryptTurnEventStrings(opts, evCtx, conversationId, turnId, {
        text: ev.text,
        toolArgs: ev.toolArgs,
        diff: ev.diff
      })
      if (encEv.anyEncrypted) anyEncrypted = true
      encryptedEvents.push({
        ...ev,
        ...(encEv.text !== undefined ? { text: encEv.text } : {}),
        ...(encEv.toolArgs !== undefined ? { toolArgs: encEv.toolArgs } : {}),
        ...(encEv.diff !== undefined ? { diff: encEv.diff } : {})
      })
    }

    let nextError = req.error
    if (typeof req.error === "string" && req.error.length > 0) {
      const encErr = yield* encryptSessionFieldString(opts, {
        tableName: "turns",
        ctx,
        recordId: turnId || conversationId,
        subPurpose: "error",
        plaintext: req.error
      })
      nextError = encErr.value
      if (encErr.encrypted) anyEncrypted = true
    }

    if (!anyEncrypted) {
      return {
        ...(req.title !== undefined ? { title: req.title } : {}),
        ...(req.userText !== undefined ? { userText: req.userText } : {}),
        ...(req.output !== undefined ? { output: req.output } : {}),
        ...(req.error !== undefined ? { error: req.error } : {}),
        ...(req.events !== undefined ? { events: req.events } : {}),
        anyEncrypted: false
      }
    }

    return {
      ...(nextTitle !== undefined ? { title: nextTitle } : {}),
      ...(nextError !== undefined ? { error: nextError } : {}),
      ...(encryptedEvents.length > 0 ? { events: encryptedEvents } : {}),
      anyEncrypted: true
    }
  })

export const encryptTurnSnapshotForBackfill = (
  opts: SessionEventStoreOptions | undefined,
  ctx: SessionTenantContext,
  turnId: string,
  checkpointRef: string | undefined,
  snapshot: TurnCheckpointSnapshot
): Effect.Effect<{ readonly encrypted: boolean; readonly snapshot: TurnCheckpointSnapshot }, EventStoreError> =>
  Effect.gen(function*() {
    if (!opts?.encryptionService || isOpaqueE2eeContext(ctx)) {
      return { encrypted: false, snapshot }
    }
    let anyEncrypted = false
    let nextWorkspace = snapshot.workspace
    if (snapshot.workspace) {
      const wsEnc = yield* encryptWorkspaceCheckpointPayload(opts, ctx, turnId, snapshot.workspace)
      nextWorkspace = wsEnc.checkpoint
      if (wsEnc.encrypted) anyEncrypted = true
    }

    let nextGitCheckpoint = snapshot.gitCheckpoint
    if (snapshot.gitCheckpoint) {
      const ref = checkpointRef ?? snapshot.gitCheckpoint.ref
      const gitEnc = yield* encryptTurnGitCheckpointPayload(
        opts,
        ctx,
        turnId,
        ref,
        snapshot.gitCheckpoint
      )
      nextGitCheckpoint = gitEnc.gitCheckpoint
      if (gitEnc.encrypted) anyEncrypted = true
    }

    let nextResumeReason = snapshot.lastResumeReason
    if (
      typeof snapshot.lastResumeReason === "string" &&
      snapshot.lastResumeReason.length > 0 &&
      !isAlreadySealedPayload(snapshot.lastResumeReason)
    ) {
      const reasonEnc = yield* encryptSessionFieldString(opts, {
        tableName: "turns",
        ctx,
        recordId: turnId,
        subPurpose: "snapshot_resume_reason",
        plaintext: snapshot.lastResumeReason
      })
      nextResumeReason = reasonEnc.value
      if (reasonEnc.encrypted) anyEncrypted = true
    }

    if (!anyEncrypted) {
      return { encrypted: false, snapshot }
    }

    return {
      encrypted: true,
      snapshot: {
        resumeAttempts: snapshot.resumeAttempts,
        ...(snapshot.lastResumeAtMs !== undefined ? { lastResumeAtMs: snapshot.lastResumeAtMs } : {}),
        ...(nextResumeReason !== undefined ? { lastResumeReason: nextResumeReason } : {}),
        ...(nextWorkspace !== undefined ? { workspace: nextWorkspace } : {}),
        ...(nextGitCheckpoint !== undefined ? { gitCheckpoint: nextGitCheckpoint } : {})
      }
    }
  })

export const decryptProjectThreadDocStrings = <
  T extends {
    readonly accountId?: string | undefined
    readonly externalId: string
    readonly teamId?: string | undefined
    readonly encryptionTier?: string | undefined
    readonly ciphertextEnvelope?: string | undefined
    readonly title: string
    readonly triageSummary?: string | undefined
    readonly blockedQuestion?: string | undefined
  }
>(
  opts: SessionEventStoreOptions | undefined,
  fallbackAccountId: string,
  fallbackTeamId: string | null | undefined,
  doc: T
): Effect.Effect<T, EventStoreError> =>
  Effect.gen(function*() {
    const ctx: SessionTenantContext = {
      accountId: doc.accountId ?? fallbackAccountId,
      teamId: doc.teamId ?? fallbackTeamId,
      encryptionTier: doc.encryptionTier,
      ciphertextEnvelope: doc.ciphertextEnvelope
    }
    const dec = yield* decryptConversationStrings(opts, ctx, doc.externalId, {
      title: doc.title,
      triageSummary: doc.triageSummary,
      blockedQuestion: doc.blockedQuestion
    })
  return {
    ...doc,
    title: dec.title,
    ...(dec.triageSummary !== undefined ? { triageSummary: dec.triageSummary } : {}),
    ...(dec.blockedQuestion !== undefined ? { blockedQuestion: dec.blockedQuestion } : {})
  }
  })

export const mapHydratedProjectThreadDoc = <
  TTriage extends string,
  TEffort extends string,
  TTarget extends string,
  THarness,
  TCaps
>(
  doc: {
    readonly externalId: string
    readonly projectId?: string | undefined
    readonly teamId?: string | undefined
    readonly title: string
    readonly branchName?: string | undefined
    readonly executionTarget?: TTarget | undefined
    readonly desktopHostId?: string | undefined
    readonly triageState?: TTriage | undefined
    readonly triageSummary?: string | undefined
    readonly blockedQuestion?: string | undefined
    readonly progressDone?: number | undefined
    readonly progressTotal?: number | undefined
    readonly threadModel?: string | undefined
    readonly threadEffort?: TEffort | undefined
    readonly providerAccountId?: string | undefined
    readonly harness?: THarness | undefined
    readonly providerCapabilities?: TCaps | undefined
    readonly unread?: boolean | undefined
    readonly createdMs: number
    readonly updatedMs: number
  },
  projectId: string,
  defaultTriage: TTriage,
  defaultTarget: TTarget,
  defaultEffort: TEffort
) => ({
  conversationId: doc.externalId,
  projectId: doc.projectId ?? projectId,
  teamId: doc.teamId ?? null,
  title: doc.title,
  branchName: doc.branchName ?? "",
  executionTarget: doc.executionTarget ?? defaultTarget,
  desktopHostId: doc.desktopHostId ?? null,
  triageState: doc.triageState ?? defaultTriage,
  triageSummary: doc.triageSummary ?? "",
  blockedQuestion: doc.blockedQuestion ?? null,
  progressDone: doc.progressDone ?? 0,
  progressTotal: doc.progressTotal ?? 0,
  model: doc.threadModel ?? "",
  effort: doc.threadEffort ?? defaultEffort,
  providerAccountId: doc.providerAccountId ?? null,
  ...(doc.harness !== undefined ? { harness: doc.harness } : {}),
  ...(doc.providerCapabilities !== undefined
    ? { providerCapabilities: doc.providerCapabilities }
    : {}),
  artifactCount: 0,
  unread: doc.unread ?? false,
  prs: [],
  createdAtMs: doc.createdMs,
  updatedAtMs: doc.updatedMs
})

export const prepareEncryptedBatchEvents = (
  options: SessionEventStoreOptions | undefined,
  ctx: SessionTenantContext,
  conversationId: string,
  slice: ReadonlyArray<Omit<AppendEventInput, "conversation">>
) =>
  Effect.forEach(
    slice,
    (item) =>
      Effect.gen(function*() {
        const compute = item.compute ?? "cloud"
        const costMsat = item.costMsat ?? 0
        if (!isComputeValid(compute, costMsat)) {
          return yield* Effect.fail(
            new EventStoreError(
              `Invalid compute/cost provenance: compute=${compute}, costMsat=${costMsat}`,
              400
            )
          )
        }
        const itemCtx: SessionTenantContext = {
          ...ctx,
          encryptionTier: item.event.encryptionTier ?? ctx.encryptionTier,
          ciphertextEnvelope: item.event.ciphertextEnvelope ?? ctx.ciphertextEnvelope
        }
        const encEv = yield* encryptTurnEventStrings(
          options,
          itemCtx,
          conversationId,
          item.turn,
          {
            text: item.event.text,
            toolArgs: item.event.toolArgs,
            diff: item.event.diff
          }
        )
        return {
          turnId: item.turn,
          kind: item.event.kind,
          ...(encEv.text !== undefined ? { text: encEv.text } : {}),
          ...(item.event.toolId !== undefined ? { toolId: item.event.toolId } : {}),
          ...(item.event.toolName !== undefined ? { toolName: item.event.toolName } : {}),
          ...(encEv.toolArgs !== undefined ? { toolArgs: encEv.toolArgs } : {}),
          ...(encEv.diff !== undefined ? { diff: encEv.diff } : {}),
          ...(item.event.failed !== undefined ? { failed: item.event.failed } : {}),
          ...(item.event.approvalStatus !== undefined
            ? { approvalStatus: item.event.approvalStatus }
            : {}),
          ...(item.event.ticket !== undefined ? { ticket: item.event.ticket } : {}),
          ...(item.event.question !== undefined ? { question: item.event.question } : {}),
          ...(item.event.options !== undefined ? { options: [...item.event.options] } : {}),
          compute: compute as "cloud" | "local" | "sandbox",
          ...(item.model !== undefined ? { model: item.model } : {}),
          costMsat,
          ...(item.sourceDevice !== undefined ? { sourceDevice: item.sourceDevice } : {}),
          ...(item.workspace !== undefined ? { workspace: item.workspace } : {}),
          ...(item.event.usage !== undefined ? { usage: item.event.usage } : {}),
          ...(item.event.stopReason !== undefined
            ? { stopReason: item.event.stopReason }
            : {}),
          ...(item.event.encryptionTier !== undefined
            ? { encryptionTier: item.event.encryptionTier }
            : {}),
          ...(item.event.keyEpoch !== undefined ? { keyEpoch: item.event.keyEpoch } : {}),
          ...(item.event.ciphertextEnvelope !== undefined
            ? { ciphertextEnvelope: item.event.ciphertextEnvelope }
            : {}),
          ...(item.event.deviceId !== undefined ? { deviceId: item.event.deviceId } : {}),
          ...(item.event.deviceOpSeq !== undefined
            ? { deviceOpSeq: item.event.deviceOpSeq }
            : {}),
          ...(item.event.createdAtMs !== undefined
            ? { createdMs: item.event.createdAtMs }
            : {})
        }
      }),
    { concurrency: 16 }
  )
