// Firm reason: 1 (Effect v4 control-plane service inside @openagentsinc/web for OpenAgents Protocol v1 Interactions, HMAC inbound correlation, and closed-loop session resume).
import { randomUUID } from "node:crypto"
import { Context, Effect, Layer } from "effect"
import type { StartTurnRequest } from "@openagentsinc/shared/api.ts"
import { makeTurnId } from "@openagentsinc/shared/cloud-wire.ts"
import {
  buildInteractionConstraintRule,
  formatInteractionResumePrompt,
  formatInteractionWithdrawnPrompt,
  parseInboundInteractionReply,
  parseInteractionDraftPayload,
  parseInteractionResolution,
  parseInteractionSlashCommand,
  redactInteractionSecrets,
  renderInteractionEmailDigest,
  renderInteractionSlackPayload,
  synthesizeInteractionFromSymbolicLedger,
  type AckInteractionResumeRequest,
  type AckInteractionResumeResponse,
  type AttentionInboxResponse,
  type CreateInteractionRequest,
  type CreateInteractionResponse,
  type InboundInteractionWebhookRequest,
  type InboundInteractionWebhookResponse,
  type InteractionChoice,
  type InteractionContextLink,
  type InteractionDeliveryChannel,
  type InteractionDeliveryReceipt,
  type InteractionDraftPayload,
  type InteractionExternalBinding,
  type InteractionKind,
  type InteractionRecord,
  type InteractionResolution,
  type InteractionResumeMode,
  type InteractionResumeQueueResponse,
  type InteractionState,
  type InteractionTargetKind,
  type LocalSessionHarness,
  type ProjectInteractionsListResponse,
  type ResolveInteractionRequest,
  type ResolveInteractionResponse,
  type WithdrawInteractionRequest
} from "@openagentsinc/shared/interactions.ts"
import {
  mintInteractionReplyToken,
  verifyInteractionReplyToken
} from "@openagentsinc/shared/node/interaction-tokens.ts"
import type { CoordinatorMessageResponse } from "@openagentsinc/shared/teams-projects.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { ConvexAdminClient, resolveConvexAdminEnv } from "./ConvexAdminClient.ts"
import {
  buildAckedInteractionUpdate,
  buildKindFilterSet,
  buildResumeQueueResponseForAccountDocs,
  countOpenAndReplyReady,
  formatAskDispatchSummary,
  HS_REPLY_DENY_FREEFORM_FORBIDDEN,
  HS_REPLY_DENY_REASON_REQUIRED,
  HS_REPLY_DENY_UNKNOWN_CHOICE,
  InteractionServiceError,
  isOpenLikeState,
  makeInteractionDeliveryTransport,
  resolveCleanOrigin,
  resolveProcessReplySecret,
  toInteractionRecord,
  validateInteractionReplyPolicy,
  type InteractionServiceOptions,
  type RecordedAskEmail,
  type RecordedAskSlack,
  type StoredInteractionDoc
} from "./interactionDelivery.ts"
import { ProjectWorkspaceStore, type ProjectWorkspaceStoreApi } from "./ProjectWorkspaceStore.ts"
import { SessionEventStore, type SessionEventStoreApi } from "./SessionEventStore.ts"
import { SessionHub, type SessionContext } from "./SessionHub.ts"

export {
  InteractionServiceError,
  type InteractionServiceOptions,
  type RecordedAskEmail,
  type RecordedAskSlack
}

export interface InteractionServiceApi {
  readonly mode: "convex" | "memory"
  readonly listProjectInteractions: (
    accountId: string,
    projectId: string,
    opts?: {
      readonly state?: InteractionState | undefined
      readonly kind?: InteractionKind | undefined
      readonly kinds?: ReadonlyArray<InteractionKind> | undefined
      readonly limit?: number | undefined
    }
  ) => Effect.Effect<ProjectInteractionsListResponse, InteractionServiceError>
  readonly listAttentionInbox: (
    accountId: string,
    opts?: {
      readonly state?: InteractionState | undefined
      readonly kind?: InteractionKind | undefined
      readonly kinds?: ReadonlyArray<InteractionKind> | undefined
      readonly limit?: number | undefined
    }
  ) => Effect.Effect<AttentionInboxResponse, InteractionServiceError>
  readonly createInteraction: (
    accountId: string,
    projectId: string,
    req: CreateInteractionRequest,
    opts?: {
      readonly origin?: string | undefined
      readonly senderLabel?: string | undefined
      readonly senderEmail?: string | undefined
    }
  ) => Effect.Effect<CreateInteractionResponse, InteractionServiceError>
  readonly resolveInteraction: (
    accountId: string,
    projectId: string,
    interactionId: string,
    req: ResolveInteractionRequest,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<ResolveInteractionResponse, InteractionServiceError>
  readonly withdrawInteraction: (
    accountId: string,
    projectId: string,
    interactionId: string,
    req?: WithdrawInteractionRequest | undefined
  ) => Effect.Effect<InteractionRecord, InteractionServiceError>
  readonly ingestExternalReply: (
    req: InboundInteractionWebhookRequest,
    opts?: {
      readonly origin?: string | undefined
    }
  ) => Effect.Effect<InboundInteractionWebhookResponse, InteractionServiceError>
  readonly listResumeQueue: (
    accountId: string,
    opts?: {
      readonly harness?: LocalSessionHarness | undefined
      readonly localSessionId?: string | undefined
      readonly cwd?: string | undefined
      readonly includeConfirm?: boolean | undefined
      readonly limit?: number | undefined
    }
  ) => Effect.Effect<InteractionResumeQueueResponse, InteractionServiceError>
  readonly ackResumeDelivery: (
    accountId: string,
    interactionId: string,
    req?: AckInteractionResumeRequest | undefined,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<AckInteractionResumeResponse, InteractionServiceError>
  readonly retargetInteraction: (
    accountId: string,
    interactionId: string,
    patch: {
      readonly projectId: string
      readonly teamId?: string | null | undefined
      readonly targetConversationId: string
    }
  ) => Effect.Effect<InteractionRecord, InteractionServiceError>
  readonly tryHandleCoordinatorSlashCommand: (
    accountId: string,
    projectId: string,
    rawText: string,
    opts: {
      readonly origin: string
      readonly ctx?: SessionContext | undefined
    }
  ) => Effect.Effect<CoordinatorMessageResponse | null, InteractionServiceError>
  readonly tryHandleSessionSlashCommand: (
    accountId: string,
    sessionId: string,
    payload: StartTurnRequest,
    opts: {
      readonly origin: string
      readonly ctx?: SessionContext | undefined
    }
  ) => Effect.Effect<SessionSnapshot | null, InteractionServiceError>
}

const WEBHOOK_RATE_WINDOW_MS = 60_000
const WEBHOOK_MAX_HITS_PER_WINDOW = 30

export const makeInteractionServiceImpl = (deps: {
  readonly workspaceStore: ProjectWorkspaceStoreApi
  readonly eventStore: SessionEventStoreApi
  readonly hub: SessionHub["Service"]
  readonly options?: InteractionServiceOptions | undefined
}): InteractionServiceApi => {
  const { workspaceStore, eventStore, hub, options } = deps
  const convex = options?.convexClient ?? null
  const secret = resolveProcessReplySecret(options?.replyTokenSecret)
  const { sendResendEmail, sendSlackAsk } = makeInteractionDeliveryTransport(options)

  const memoryDocs = new Map<string, StoredInteractionDoc>()
  const byTokenDigest = new Map<string, string>()
  const webhookRateBuckets = new Map<string, { windowStartMs: number; hits: number }>()

  const cacheDoc = (doc: StoredInteractionDoc): void => {
    memoryDocs.set(doc.interactionId, doc)
    if (doc.primaryReplyTokenDigest) {
      byTokenDigest.set(doc.primaryReplyTokenDigest, doc.interactionId)
    }
  }

  const persistDoc = (
    doc: StoredInteractionDoc
  ): Effect.Effect<StoredInteractionDoc, InteractionServiceError> =>
    Effect.gen(function*() {
      cacheDoc(doc)
      if (convex) {
        const saved = yield* convex
          .mutation<StoredInteractionDoc>("projectPrimitives:upsertInteractionInternal", {
            interactionId: doc.interactionId,
            ...(doc.projectId !== undefined ? { projectId: doc.projectId } : {}),
            ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
            accountId: doc.accountId,
            ...(doc.recipientAccountId !== undefined
              ? { recipientAccountId: doc.recipientAccountId }
              : {}),
            ...(doc.recipientRef !== undefined ? { recipientRef: doc.recipientRef } : {}),
            targetKind: doc.targetKind,
            targetId: doc.targetId,
            ...(doc.targetSubId !== undefined ? { targetSubId: doc.targetSubId } : {}),
            kind: doc.kind,
            state: doc.state,
            title: doc.title,
            prompt: doc.prompt,
            choices: [...doc.choices],
            allowFreeform: doc.allowFreeform,
            ...(doc.draftPayloadJson !== undefined
              ? { draftPayloadJson: doc.draftPayloadJson }
              : {}),
            ...(doc.contextArtifactId !== undefined
              ? { contextArtifactId: doc.contextArtifactId }
              : {}),
            resumeMode: doc.resumeMode,
            externalBindings: [...doc.externalBindings],
            ...(doc.primaryReplyTokenDigest !== undefined
              ? { primaryReplyTokenDigest: doc.primaryReplyTokenDigest }
              : {}),
            ...(doc.deadlineMs !== undefined ? { deadlineMs: doc.deadlineMs } : {}),
            nowMs: doc.updatedMs
          })
          .pipe(
            Effect.mapError((err) => new InteractionServiceError(err.message, err.status || 502))
          )
        cacheDoc(saved)
        return saved
      }
      return doc
    })

  const persistResolution = (
    doc: StoredInteractionDoc
  ): Effect.Effect<StoredInteractionDoc, InteractionServiceError> =>
    Effect.gen(function*() {
      cacheDoc(doc)
      if (convex) {
        const patched = yield* convex
          .mutation<StoredInteractionDoc | null>("projectPrimitives:resolveInteractionInternal", {
            interactionId: doc.interactionId,
            state: doc.state,
            ...(doc.resolutionJson !== undefined ? { resolutionJson: doc.resolutionJson } : {}),
            ...(doc.resolvedByAccountId !== undefined
              ? { resolvedByAccountId: doc.resolvedByAccountId }
              : {}),
            ...(doc.resolvedByLabel !== undefined
              ? { resolvedByLabel: doc.resolvedByLabel }
              : {}),
            nowMs: doc.updatedMs
          })
          .pipe(
            Effect.mapError((err) => new InteractionServiceError(err.message, err.status || 502))
          )
        if (patched) {
          cacheDoc(patched)
          return patched
        }
      }
      return doc
    })

  const ensureWorkspaceAccess = (accountId: string, projectId: string) =>
    workspaceStore.getWorkspace(accountId, projectId).pipe(
      Effect.mapError((err) => new InteractionServiceError(err.message, err.status)),
      Effect.flatMap((bundle) =>
        bundle
          ? Effect.succeed(bundle)
          : Effect.fail(new InteractionServiceError("Project not found", 404))
      )
    )

  const resumeBoundConversation = (input: {
    readonly ownerAccountId: string
    readonly projectId?: string | undefined
    readonly conversationId: string
    readonly resumePrompt: string
    readonly appliedConstraintRule: string
    readonly respondentLabel: string
    readonly ctx?: SessionContext | undefined
  }): Effect.Effect<boolean> =>
    Effect.gen(function*() {
      if (input.projectId) {
        yield* workspaceStore
          .updateThreadState(input.ownerAccountId, input.projectId, input.conversationId, {
            triageState: "working",
            triageSummary: `Resolved ask (${input.respondentLabel}): ${input.appliedConstraintRule.slice(0, 110)}`,
            blockedQuestion: null,
            unread: false
          })
          .pipe(Effect.ignore)
      }
      const effectiveCtx: SessionContext = input.ctx ?? {
        accountId: input.ownerAccountId,
        accountKind: "person",
        label: input.respondentLabel
      }
      return yield* hub
        .steer(input.conversationId, { steer: input.resumePrompt }, effectiveCtx)
        .pipe(
          Effect.as(true),
          Effect.catch(() =>
            hub
              .startTurn(
                input.conversationId,
                {
                  task: input.resumePrompt,
                  model: "google/gemini-4-neon",
                  mode: "auto",
                  ...(input.projectId ? { projectId: input.projectId } : {}),
                  extraPinnedContext: input.appliedConstraintRule
                },
                effectiveCtx
              )
              .pipe(
                Effect.as(true),
                Effect.catch(() =>
                  Effect.gen(function*() {
                    yield* eventStore
                      .ensureConversation(input.ownerAccountId, input.conversationId, {
                        ...(input.projectId ? { projectId: input.projectId } : {})
                      })
                      .pipe(Effect.ignore)
                    const fallbackTurnId = makeTurnId()
                    yield* eventStore
                      .appendEvent(input.ownerAccountId, {
                        conversation: input.conversationId,
                        turn: fallbackTurnId,
                        event: { kind: "user_message", text: input.resumePrompt }
                      })
                      .pipe(Effect.ignore)
                    yield* hub
                      .enqueueTurn(
                        input.conversationId,
                        {
                          task: input.resumePrompt,
                          model: "google/gemini-4-neon",
                          effort: "medium",
                          gated: false
                        },
                        effectiveCtx
                      )
                      .pipe(Effect.ignore)
                    return true
                  })
                )
              )
          )
        )
    })

  const listProjectInteractionsImpl: InteractionServiceApi["listProjectInteractions"] = (
    accountId,
    projectId,
    opts
  ) =>
    Effect.gen(function*() {
      yield* ensureWorkspaceAccess(accountId, projectId)
      const cap = Math.max(1, Math.min(250, Math.floor(opts?.limit ?? 100)))
      const allowedKinds = buildKindFilterSet(opts)
      if (convex) {
        const docs = yield* convex
          .query<ReadonlyArray<StoredInteractionDoc>>(
            "projectPrimitives:listProjectInteractions",
            {
              projectId,
              ...(opts?.state !== undefined ? { state: opts.state } : {}),
              limit: cap
            },
            { actingAsAccountId: accountId }
          )
          .pipe(
            Effect.mapError((err) => new InteractionServiceError(err.message, err.status || 502))
          )
        for (const d of docs) cacheDoc(d)
        const interactions = docs
          .filter((d) => (allowedKinds ? allowedKinds.has(d.kind) : true))
          .slice(0, cap)
          .map(toInteractionRecord)
        return { projectId, interactions, ...countOpenAndReplyReady(interactions) }
      }
      const filtered = [...memoryDocs.values()]
        .filter(
          (d) =>
            d.projectId === projectId &&
            (opts?.state === undefined || d.state === opts.state) &&
            (allowedKinds === null || allowedKinds.has(d.kind))
        )
        .sort((a, b) => b.updatedMs - a.updatedMs)
        .slice(0, cap)
        .map(toInteractionRecord)
      return { projectId, interactions: filtered, ...countOpenAndReplyReady(filtered) }
    })

  const listAttentionInboxImpl: InteractionServiceApi["listAttentionInbox"] = (accountId, opts) =>
    Effect.gen(function*() {
      const cap = Math.max(1, Math.min(250, Math.floor(opts?.limit ?? 100)))
      const allowedKinds = buildKindFilterSet(opts)
      if (convex) {
        const statesToQuery: ReadonlyArray<InteractionState> =
          opts?.state !== undefined ? [opts.state] : ["open", "viewed", "draft"]
        const batches = yield* Effect.all(
          statesToQuery.map((st) =>
            convex
              .query<ReadonlyArray<StoredInteractionDoc>>(
                "projectPrimitives:listAttentionInbox",
                { state: st, limit: cap },
                { actingAsAccountId: accountId }
              )
              .pipe(Effect.orElseSucceed(() => []))
          )
        )
        const seen = new Set<string>()
        const merged: Array<StoredInteractionDoc> = []
        for (const batch of batches) {
          for (const d of batch) {
            if (seen.has(d.interactionId)) continue
            seen.add(d.interactionId)
            cacheDoc(d)
            if (allowedKinds && !allowedKinds.has(d.kind)) continue
            merged.push(d)
          }
        }
        merged.sort((a, b) => b.updatedMs - a.updatedMs)
        const interactions = merged.slice(0, cap).map(toInteractionRecord)
        return { interactions, ...countOpenAndReplyReady(interactions) }
      }
      const filtered = [...memoryDocs.values()]
        .filter((d) => {
          const matches = d.accountId === accountId || d.recipientAccountId === accountId
          if (!matches) return false
          if (allowedKinds && !allowedKinds.has(d.kind)) return false
          return opts?.state !== undefined ? d.state === opts.state : isOpenLikeState(d.state)
        })
        .sort((a, b) => b.updatedMs - a.updatedMs)
        .slice(0, cap)
        .map(toInteractionRecord)
      return { interactions: filtered, ...countOpenAndReplyReady(filtered) }
    })

  const createInteractionImpl: InteractionServiceApi["createInteraction"] = (
    accountId,
    projectId,
    req,
    opts
  ) =>
    Effect.gen(function*() {
      const bundle = yield* ensureWorkspaceAccess(accountId, projectId)
      const nowMs = Date.now()
      const interactionId = `ixn_${randomUUID().replace(/-/g, "").slice(0, 16)}`
      const targetKind: InteractionTargetKind = req.targetKind ?? "conversation"
      const targetId = (req.targetId ?? "").trim() || bundle.coordinatorConversationId
      const targetThread = bundle.threads.find((t) => t.conversationId === targetId)

      const recentEvents = yield* eventStore
        .listEvents(accountId, targetId, 0, 40)
        .pipe(Effect.orElseSucceed(() => []))
      const latestAssistantText =
        [...recentEvents]
          .reverse()
          .find((e) => (e.kind === "text_delta" || e.kind === "completed") && e.text.trim().length > 0)
          ?.text ?? targetThread?.blockedQuestion

      const synthesized = synthesizeInteractionFromSymbolicLedger({
        ledger: req.ledgerSnapshot ?? null,
        ...(req.prompt !== undefined ? { guidance: req.prompt } : {}),
        sessionTitle: targetThread?.title ?? bundle.project.name,
        ...(latestAssistantText ? { recentQuestionText: latestAssistantText } : {})
      })

      const finalTitle = redactInteractionSecrets((req.title ?? "").trim() || synthesized.title)
      const finalPrompt = redactInteractionSecrets((req.prompt ?? "").trim() || synthesized.prompt)
      const finalChoices: ReadonlyArray<InteractionChoice> =
        req.choices && req.choices.length > 0
          ? req.choices.map((c) => ({
              id: c.id,
              label: redactInteractionSecrets(c.label),
              ...(c.description !== undefined
                ? { description: redactInteractionSecrets(c.description) }
                : {}),
              ...(c.recommended !== undefined ? { recommended: c.recommended } : {}),
              ...(c.requireReason !== undefined ? { requireReason: c.requireReason } : {})
            }))
          : synthesized.choices
      const supportingContext = redactInteractionSecrets(
        (req.supportingContext ?? "").trim() || synthesized.supportingContext
      )

      const channel: InteractionDeliveryChannel = req.channel ?? "in_app"
      const recipientRef = (req.recipientRef ?? "").trim()
      if ((channel === "email" || channel === "slack") && recipientRef.length === 0) {
        return yield* Effect.fail(
          new InteractionServiceError(`recipientRef is required when channel="${channel}"`, 400)
        )
      }

      const isExternal =
        channel === "email" || channel === "slack" || channel === "sms" || channel === "mcp_push"
      const heldForTaint = Boolean(req.sessionTainted) && isExternal && req.confirmTaintedSend !== true
      const origin = resolveCleanOrigin(opts?.origin, options?.publicOrigin)
      const workspaceUrl = `${origin}/projects/${encodeURIComponent(projectId)}`
      const oneClickBaseUrl = `${origin}/api/webhooks/interactions/one-click`
      const senderLabel =
        (opts?.senderLabel ?? "").trim() || (opts?.senderEmail ?? "").trim() || "OpenAgents Teammate"

      let replyToken: string | undefined
      let replyTokenDigest: string | undefined
      if (isExternal && !heldForTaint) {
        const minted = mintInteractionReplyToken({
          interactionId,
          channel,
          secret,
          nowMs,
          ...(req.deadlineMs && req.deadlineMs > nowMs ? { ttlMs: req.deadlineMs - nowMs } : {})
        })
        replyToken = minted.token
        replyTokenDigest = minted.tokenDigest
      }

      const externalBindings: Array<InteractionExternalBinding> = []
      let deliveryReceipt: InteractionDeliveryReceipt = {
        channel,
        delivered: channel === "in_app",
        mode: heldForTaint ? "held_tainted" : channel === "in_app" ? "in_app" : "dry_run",
        recipient: recipientRef || "in_app"
      }

      if (heldForTaint) {
        externalBindings.push({
          channel,
          recipient: recipientRef,
          deliveryStatus: "queued",
          errorMessage: "Held as draft: session has untrusted external taint; confirm before sending."
        })
      } else if (channel === "email") {
        const rendered = renderInteractionEmailDigest({
          interactionId,
          projectName: bundle.project.name,
          senderLabel,
          title: finalTitle,
          prompt: finalPrompt,
          supportingContext,
          choices: finalChoices,
          ...(req.subject !== undefined ? { subject: req.subject } : {}),
          workspaceUrl,
          oneClickBaseUrl,
          ...(replyToken ? { replyToken } : {})
        })
        const sent = yield* sendResendEmail({
          interactionId, accountId, projectId, recipient: recipientRef,
          subject: rendered.subject, text: rendered.text, html: rendered.html, replyToken: replyToken ?? ""
        })
        externalBindings.push({
          channel: "email",
          recipient: recipientRef,
          subject: rendered.subject,
          ...(sent.threadId ? { externalThreadId: sent.threadId } : {}),
          ...(sent.messageId ? { externalMessageId: sent.messageId } : {}),
          ...(replyTokenDigest ? { replyTokenDigest } : {}),
          ...(sent.delivered ? { deliveredAtMs: nowMs } : {}),
          deliveryStatus: sent.error ? "failed" : sent.delivered ? "sent" : "queued",
          ...(sent.error ? { errorMessage: sent.error } : {})
        })
        deliveryReceipt = {
          channel: "email",
          delivered: sent.delivered,
          mode: sent.mode,
          recipient: recipientRef,
          subject: rendered.subject,
          ...(sent.messageId ? { externalMessageId: sent.messageId } : {}),
          oneClickBaseUrl,
          ...(replyToken ? { replyTokenPreview: `${replyToken.slice(0, 14)}…` } : {}),
          ...(sent.error ? { error: sent.error } : {})
        }
      } else if (channel === "slack") {
        const rendered = renderInteractionSlackPayload({
          interactionId,
          projectName: bundle.project.name,
          senderLabel,
          title: finalTitle,
          prompt: finalPrompt,
          supportingContext,
          choices: finalChoices,
          ...(req.subject !== undefined ? { subject: req.subject } : {}),
          workspaceUrl,
          oneClickBaseUrl,
          ...(replyToken ? { replyToken } : {})
        })
        const sent = yield* sendSlackAsk({
          interactionId, accountId, projectId, recipient: recipientRef,
          text: rendered.text, blocks: rendered.blocks, replyToken: replyToken ?? ""
        })
        externalBindings.push({
          channel: "slack",
          recipient: recipientRef,
          subject: rendered.text.split("\n")[0] ?? finalTitle,
          ...(sent.threadId ? { externalThreadId: sent.threadId } : {}),
          ...(sent.messageId ? { externalMessageId: sent.messageId } : {}),
          ...(replyTokenDigest ? { replyTokenDigest } : {}),
          ...(sent.delivered ? { deliveredAtMs: nowMs } : {}),
          deliveryStatus: sent.error ? "failed" : sent.delivered ? "sent" : "queued",
          ...(sent.error ? { errorMessage: sent.error } : {})
        })
        deliveryReceipt = {
          channel: "slack",
          delivered: sent.delivered,
          mode: sent.mode,
          recipient: recipientRef,
          oneClickBaseUrl,
          ...(replyToken ? { replyTokenPreview: `${replyToken.slice(0, 14)}…` } : {}),
          ...(sent.error ? { error: sent.error } : {})
        }
      }

      if (req.localSessionBinding) {
        externalBindings.push({
          channel: "mcp_push",
          recipient: `${req.localSessionBinding.harness}:${req.localSessionBinding.localSessionId}`,
          ...(req.localSessionBinding.cwd ? { subject: req.localSessionBinding.cwd } : {}),
          deliveryStatus: "queued"
        })
      }

      const sanitizedContextLinks: ReadonlyArray<InteractionContextLink> | undefined =
        req.contextLinks && req.contextLinks.length > 0
          ? req.contextLinks
              .map((link) => ({
                label: redactInteractionSecrets(link.label.trim()),
                url: redactInteractionSecrets(link.url.trim())
              }))
              .filter((link) => link.label.length > 0 && link.url.length > 0)
          : undefined

      const draftPayload: InteractionDraftPayload = {
        ...(supportingContext.length > 0 ? { supportingContext } : {}),
        ...(req.requireReason !== undefined ? { requireReason: req.requireReason } : {}),
        ...(sanitizedContextLinks && sanitizedContextLinks.length > 0
          ? { contextLinks: [...sanitizedContextLinks] }
          : {}),
        ...(req.sessionTainted !== undefined ? { sessionTainted: req.sessionTainted } : {}),
        ...(req.taintSources !== undefined ? { taintSources: [...req.taintSources] } : {}),
        ...(req.localSessionBinding !== undefined
          ? { localSessionBinding: req.localSessionBinding }
          : {})
      }
      const resumeMode: InteractionResumeMode =
        req.resumeMode ?? (channel === "in_app" ? "auto" : "confirm")

      const saved = yield* persistDoc({
        interactionId,
        projectId,
        ...(bundle.project.teamId ? { teamId: bundle.project.teamId } : {}),
        accountId,
        ...(req.recipientAccountId ? { recipientAccountId: req.recipientAccountId } : {}),
        ...(recipientRef ? { recipientRef } : {}),
        targetKind,
        targetId,
        ...(req.targetSubId ? { targetSubId: req.targetSubId } : {}),
        kind: req.kind ?? "question",
        state: heldForTaint ? "draft" : "open",
        title: finalTitle,
        prompt: finalPrompt,
        choices: finalChoices,
        allowFreeform: req.allowFreeform ?? true,
        ...(req.requireReason !== undefined ? { requireReason: req.requireReason } : {}),
        ...(sanitizedContextLinks && sanitizedContextLinks.length > 0
          ? { contextLinks: sanitizedContextLinks }
          : {}),
        ...(Object.keys(draftPayload).length > 0
          ? { draftPayloadJson: JSON.stringify(draftPayload) }
          : {}),
        ...(req.contextArtifactId ? { contextArtifactId: req.contextArtifactId } : {}),
        resumeMode,
        externalBindings,
        ...(replyTokenDigest ? { primaryReplyTokenDigest: replyTokenDigest } : {}),
        ...(req.deadlineMs !== undefined ? { deadlineMs: req.deadlineMs } : {}),
        createdMs: nowMs,
        updatedMs: nowMs
      })

      if (targetKind === "conversation" && targetThread) {
        yield* workspaceStore
          .updateThreadState(accountId, projectId, targetId, {
            triageState: "waiting_on_user",
            triageSummary: recipientRef
              ? `[ASK] Waiting on ${recipientRef}: ${finalTitle}`
              : `[ASK] ${finalTitle}`,
            blockedQuestion: finalPrompt
          })
          .pipe(Effect.ignore)
      }

      return { interaction: toInteractionRecord(saved), delivery: deliveryReceipt }
    })

  const lookupProjectInteractionDoc = (
    accountId: string,
    projectId: string,
    interactionId: string
  ): Effect.Effect<StoredInteractionDoc, InteractionServiceError> =>
    Effect.gen(function*() {
      yield* ensureWorkspaceAccess(accountId, projectId)
      const cached = memoryDocs.get(interactionId)
      if (cached && cached.projectId === projectId) return cached
      if (convex) {
        const listed = yield* convex
          .query<ReadonlyArray<StoredInteractionDoc>>(
            "projectPrimitives:listProjectInteractions",
            { projectId, limit: 250 },
            { actingAsAccountId: accountId }
          )
          .pipe(
            Effect.mapError((err) => new InteractionServiceError(err.message, err.status || 502))
          )
        for (const d of listed) cacheDoc(d)
        const found = listed.find((d) => d.interactionId === interactionId)
        if (found) return found
      }
      return yield* Effect.fail(new InteractionServiceError("Interaction not found", 404))
    })

  const resolveInteractionImpl: InteractionServiceApi["resolveInteraction"] = (
    accountId,
    projectId,
    interactionId,
    req,
    ctx
  ) =>
    Effect.gen(function*() {
      const existing = yield* lookupProjectInteractionDoc(accountId, projectId, interactionId)
      if (existing.state === "withdrawn") {
        return yield* Effect.fail(
          new InteractionServiceError("Cannot resolve a withdrawn interaction", 409)
        )
      }
      const nowMs = Date.now()
      const existingDraft = parseInteractionDraftPayload(existing.draftPayloadJson)
      const pendingReply = existingDraft?.pendingExternalReply
      const chosenId = (req.choiceId ?? pendingReply?.choiceId ?? "").trim() || undefined
      const matchedChoice = chosenId ? existing.choices.find((c) => c.id === chosenId) : undefined
      const choiceLabel = matchedChoice?.label ?? pendingReply?.choiceLabel
      const rawReason = (
        req.reason ??
        req.note ??
        req.freeformText ??
        pendingReply?.freeformText ??
        ""
      ).trim()
      const freeformText = rawReason.length > 0 ? rawReason : undefined

      if (!chosenId && !choiceLabel && !freeformText) {
        return yield* Effect.fail(
          new InteractionServiceError(
            "Provide a choiceId, freeformText, or confirm a pending external reply",
            400
          )
        )
      }

      const isFreeform = !chosenId && !choiceLabel
      const choiceKnown = existing.choices.length === 0 || Boolean(matchedChoice)
      const requireReason = Boolean(
        existing.requireReason ?? existingDraft?.requireReason ?? matchedChoice?.requireReason
      )
      const policyVerdict = validateInteractionReplyPolicy({
        choiceKnown,
        allowFreeform: existing.allowFreeform,
        isFreeform,
        requireReason,
        reasonLen: rawReason.length
      })
      if (policyVerdict === HS_REPLY_DENY_UNKNOWN_CHOICE) {
        return yield* Effect.fail(
          new InteractionServiceError(
            `unknown_interaction_choice: Choice "${chosenId ?? ""}" does not match any option on interaction ${interactionId}`,
            400,
            "unknown_interaction_choice"
          )
        )
      }
      if (policyVerdict === HS_REPLY_DENY_FREEFORM_FORBIDDEN) {
        return yield* Effect.fail(
          new InteractionServiceError(
            "freeform_reply_forbidden: Freeform replies are disabled for this interaction",
            400,
            "freeform_reply_forbidden"
          )
        )
      }
      if (policyVerdict === HS_REPLY_DENY_REASON_REQUIRED) {
        return yield* Effect.fail(
          new InteractionServiceError(
            "interaction_reason_required: A non-empty reason or note is required to resolve this interaction",
            400,
            "interaction_reason_required"
          )
        )
      }

      const respondentLabel =
        (req.respondentLabel ?? "").trim() ||
        pendingReply?.respondentLabel ||
        ctx?.label ||
        ctx?.email ||
        accountId
      const resolutionChannel: InteractionDeliveryChannel = pendingReply?.channel ?? "in_app"
      const appliedConstraintRule = buildInteractionConstraintRule(existing, {
        channel: resolutionChannel,
        respondentLabel,
        ...(choiceLabel ? { choiceLabel } : {}),
        ...(freeformText ? { freeformText } : {})
      })

      const shouldInject = req.injectIntoSession ?? existing.resumeMode !== "manual"
      let resumedSession = false
      let resumedConversationId: string | undefined
      if (shouldInject && existing.targetKind === "conversation") {
        const resumePrompt = formatInteractionResumePrompt(existing, {
          channel: resolutionChannel,
          respondentLabel,
          ...(choiceLabel ? { choiceLabel } : {}),
          ...(freeformText ? { freeformText } : {})
        })
        resumedSession = yield* resumeBoundConversation({
          ownerAccountId: existing.accountId,
          projectId,
          conversationId: existing.targetId,
          resumePrompt,
          appliedConstraintRule,
          respondentLabel,
          ctx
        })
        if (resumedSession) resumedConversationId = existing.targetId
      }

      const resolution: InteractionResolution = {
        channel: resolutionChannel,
        outcome: "resolved",
        respondentAccountId: accountId,
        respondentLabel,
        ...(chosenId ? { choiceId: chosenId } : {}),
        ...(choiceLabel ? { choiceLabel } : {}),
        ...(freeformText ? { freeformText, reason: freeformText } : {}),
        resolvedAtMs: nowMs,
        resumedSession,
        ...(resumedConversationId ? { resumedConversationId } : {}),
        appliedConstraintRule
      }

      const cleanedDraft: InteractionDraftPayload | undefined = existingDraft
        ? {
            ...(existingDraft.supportingContext
              ? { supportingContext: existingDraft.supportingContext }
              : {}),
            ...(existingDraft.requireReason !== undefined
              ? { requireReason: existingDraft.requireReason }
              : {}),
            ...(existingDraft.contextLinks !== undefined
              ? { contextLinks: existingDraft.contextLinks }
              : {}),
            ...(existingDraft.sessionTainted !== undefined
              ? { sessionTainted: existingDraft.sessionTainted }
              : {}),
            ...(existingDraft.taintSources !== undefined
              ? { taintSources: existingDraft.taintSources }
              : {}),
            ...(existingDraft.localSessionBinding !== undefined
              ? { localSessionBinding: existingDraft.localSessionBinding }
              : {})
          }
        : undefined

      const saved = yield* persistResolution({
        ...existing,
        state: "resolved",
        ...(cleanedDraft && Object.keys(cleanedDraft).length > 0
          ? { draftPayloadJson: JSON.stringify(cleanedDraft) }
          : {}),
        resolutionJson: JSON.stringify(resolution),
        resolvedByAccountId: accountId,
        resolvedByLabel: respondentLabel,
        updatedMs: nowMs,
        resolvedMs: nowMs
      })
      return {
        interaction: toInteractionRecord(saved),
        resumedSession,
        ...(resumedConversationId ? { resumedConversationId } : {}),
        appliedConstraintRule
      }
    })

  const withdrawInteractionImpl: InteractionServiceApi["withdrawInteraction"] = (
    accountId,
    projectId,
    interactionId,
    req
  ) =>
    Effect.gen(function*() {
      const existing = yield* lookupProjectInteractionDoc(accountId, projectId, interactionId)
      const nowMs = Date.now()
      const cleanReason = (req?.reason ?? "").trim() || undefined
      const defaultResumeOnWithdraw =
        (existing.targetKind === "managed_session" ||
          existing.targetKind === "workflow_run" ||
          existing.targetKind === "conversation") &&
        existing.resumeMode !== "manual"
      const shouldResume = req?.resumeOnWithdraw ?? defaultResumeOnWithdraw

      let resumedSession = false
      let resumedConversationId: string | undefined
      let resolutionJson = existing.resolutionJson
      const existingDraft = parseInteractionDraftPayload(existing.draftPayloadJson)
      let nextDraftJson = existing.draftPayloadJson

      if (shouldResume) {
        const appliedConstraintRule = redactInteractionSecrets(
          `[Withdrawn ${existing.interactionId} by ${accountId}] ${existing.title}${
            cleanReason ? `: ${cleanReason}` : ""
          } (outcome=withdrawn, run continues)`
        ).slice(0, 220)
        const resumePrompt = formatInteractionWithdrawnPrompt(existing, {
          respondentLabel: accountId,
          ...(cleanReason ? { reason: cleanReason } : {})
        })

        if (existing.targetKind === "conversation") {
          resumedSession = yield* resumeBoundConversation({
            ownerAccountId: existing.accountId,
            projectId,
            conversationId: existing.targetId,
            resumePrompt,
            appliedConstraintRule,
            respondentLabel: accountId
          })
          if (resumedSession) resumedConversationId = existing.targetId
        } else if (
          existing.targetKind === "managed_session" ||
          existing.targetKind === "workflow_run"
        ) {
          resumedSession = true
        }

        const withdrawnResolution: InteractionResolution = {
          channel: "in_app",
          outcome: "withdrawn",
          respondentAccountId: accountId,
          respondentLabel: accountId,
          ...(cleanReason ? { freeformText: cleanReason, reason: cleanReason } : {}),
          resolvedAtMs: nowMs,
          resumedSession,
          ...(resumedConversationId ? { resumedConversationId } : {}),
          appliedConstraintRule
        }
        resolutionJson = JSON.stringify(withdrawnResolution)
        const nextDraft: InteractionDraftPayload = {
          ...(existingDraft ?? {}),
          withdrawResumePending: true
        }
        nextDraftJson = JSON.stringify(nextDraft)
      }

      const updatedDoc: StoredInteractionDoc = {
        ...existing,
        state: "withdrawn",
        ...(nextDraftJson !== undefined ? { draftPayloadJson: nextDraftJson } : {}),
        ...(resolutionJson !== undefined ? { resolutionJson } : {}),
        resolvedByAccountId: accountId,
        resolvedByLabel: cleanReason ? cleanReason.slice(0, 120) : accountId,
        updatedMs: nowMs,
        resolvedMs: nowMs
      }
      if (nextDraftJson !== existing.draftPayloadJson) {
        yield* persistDoc(updatedDoc)
      }
      const saved = yield* persistResolution(updatedDoc)
      return toInteractionRecord(saved)
    })

  const ingestExternalReplyImpl: InteractionServiceApi["ingestExternalReply"] = (req) =>
    Effect.gen(function*() {
      const nowMs = Date.now()
      const verified = verifyInteractionReplyToken({ token: req.replyToken, secret, nowMs })
      if (!verified.ok) {
        return yield* Effect.fail(
          new InteractionServiceError(
            `Invalid or expired interaction reply token (${verified.reason})`,
            401
          )
        )
      }

      const bucketKey = verified.claims.interactionId
      const existingBucket = webhookRateBuckets.get(bucketKey)
      if (!existingBucket || nowMs - existingBucket.windowStartMs > WEBHOOK_RATE_WINDOW_MS) {
        webhookRateBuckets.set(bucketKey, { windowStartMs: nowMs, hits: 1 })
      } else {
        existingBucket.hits += 1
        if (existingBucket.hits > WEBHOOK_MAX_HITS_PER_WINDOW) {
          return yield* Effect.fail(
            new InteractionServiceError("Too many reply webhook deliveries", 429)
          )
        }
      }

      let existing: StoredInteractionDoc | null = null
      if (convex) {
        existing = yield* convex
          .query<StoredInteractionDoc | null>(
            "projectPrimitives:getInteractionByReplyTokenInternal",
            { replyTokenDigest: verified.tokenDigest }
          )
          .pipe(
            Effect.mapError((err) => new InteractionServiceError(err.message, err.status || 502))
          )
        if (existing) cacheDoc(existing)
      }
      if (!existing) {
        const mappedId = byTokenDigest.get(verified.tokenDigest)
        if (mappedId) existing = memoryDocs.get(mappedId) ?? null
      }

      if (!existing || existing.interactionId !== verified.claims.interactionId) {
        return yield* Effect.fail(
          new InteractionServiceError("Interaction not found for reply token", 404)
        )
      }
      if (existing.state === "resolved") {
        return {
          ok: true,
          status:
            existing.resumeMode === "auto" ? ("auto_resumed" as const) : ("resolved_manual" as const),
          interaction: toInteractionRecord(existing),
          resumedSession: false
        }
      }
      if (existing.state === "withdrawn" || existing.state === "expired") {
        return yield* Effect.fail(
          new InteractionServiceError(`Interaction is ${existing.state}`, 409)
        )
      }

      const parsedReply = parseInboundInteractionReply({
        ...(req.text !== undefined ? { rawText: req.text } : {}),
        ...(req.choiceId !== undefined ? { explicitChoiceId: req.choiceId } : {}),
        choices: existing.choices
      })
      if (!parsedReply.choiceId && !parsedReply.freeformText) {
        return yield* Effect.fail(
          new InteractionServiceError("Reply contained no choice or message text", 400)
        )
      }

      const replyChannel: InteractionDeliveryChannel = req.channel ?? verified.claims.channel
      const respondentLabel =
        (req.sender ?? "").trim() || existing.recipientRef || `External (${replyChannel})`
      const updatedBindings = existing.externalBindings.map((b) =>
        b.channel === replyChannel
          ? {
              ...b,
              deliveryStatus: "replied" as const,
              ...(req.externalMessageId ? { externalMessageId: req.externalMessageId } : {})
            }
          : b
      )

      if (existing.resumeMode === "confirm") {
        const prevDraft = parseInteractionDraftPayload(existing.draftPayloadJson) ?? {}
        const nextDraft: InteractionDraftPayload = {
          ...prevDraft,
          pendingExternalReply: {
            channel: replyChannel,
            respondentLabel,
            ...(parsedReply.choiceId ? { choiceId: parsedReply.choiceId } : {}),
            ...(parsedReply.choiceLabel ? { choiceLabel: parsedReply.choiceLabel } : {}),
            ...(parsedReply.freeformText ? { freeformText: parsedReply.freeformText } : {}),
            rawText: parsedReply.cleanedText || parsedReply.choiceLabel || "",
            receivedAtMs: nowMs,
            ...(req.externalMessageId ? { externalMessageId: req.externalMessageId } : {})
          }
        }
        const saved = yield* persistDoc({
          ...existing,
          state: "viewed",
          draftPayloadJson: JSON.stringify(nextDraft),
          externalBindings: updatedBindings,
          updatedMs: nowMs
        })
        if (existing.projectId && existing.targetKind === "conversation") {
          yield* workspaceStore
            .updateThreadState(existing.accountId, existing.projectId, existing.targetId, {
              triageState: "waiting_on_user",
              triageSummary: `[ASK Reply Ready] ${respondentLabel}: ${
                parsedReply.choiceLabel ?? parsedReply.freeformText ?? "Replied"
              }`.slice(0, 140),
              unread: true
            })
            .pipe(Effect.ignore)
        }
        return {
          ok: true,
          status: "queued_for_confirmation" as const,
          interaction: toInteractionRecord(saved),
          resumedSession: false
        }
      }

      const appliedConstraintRule = buildInteractionConstraintRule(existing, {
        channel: replyChannel,
        respondentLabel,
        ...(parsedReply.choiceLabel ? { choiceLabel: parsedReply.choiceLabel } : {}),
        ...(parsedReply.freeformText ? { freeformText: parsedReply.freeformText } : {})
      })
      let resumedSession = false
      let resumedConversationId: string | undefined
      if (existing.resumeMode === "auto" && existing.targetKind === "conversation") {
        const resumePrompt = formatInteractionResumePrompt(existing, {
          channel: replyChannel,
          respondentLabel,
          ...(parsedReply.choiceLabel ? { choiceLabel: parsedReply.choiceLabel } : {}),
          ...(parsedReply.freeformText ? { freeformText: parsedReply.freeformText } : {})
        })
        resumedSession = yield* resumeBoundConversation({
          ownerAccountId: existing.accountId,
          ...(existing.projectId ? { projectId: existing.projectId } : {}),
          conversationId: existing.targetId,
          resumePrompt,
          appliedConstraintRule,
          respondentLabel
        })
        if (resumedSession) resumedConversationId = existing.targetId
      }

      const resolution: InteractionResolution = {
        channel: replyChannel,
        respondentLabel,
        ...(parsedReply.choiceId ? { choiceId: parsedReply.choiceId } : {}),
        ...(parsedReply.choiceLabel ? { choiceLabel: parsedReply.choiceLabel } : {}),
        ...(parsedReply.freeformText ? { freeformText: parsedReply.freeformText } : {}),
        resolvedAtMs: nowMs,
        resumedSession,
        ...(resumedConversationId ? { resumedConversationId } : {}),
        appliedConstraintRule
      }
      const saved = yield* persistResolution({
        ...existing,
        state: "resolved",
        externalBindings: updatedBindings,
        resolutionJson: JSON.stringify(resolution),
        resolvedByLabel: respondentLabel,
        updatedMs: nowMs,
        resolvedMs: nowMs
      })
      return {
        ok: true,
        status:
          existing.resumeMode === "auto" ? ("auto_resumed" as const) : ("resolved_manual" as const),
        interaction: toInteractionRecord(saved),
        resumedSession
      }
    })

  const listResumeQueueImpl: InteractionServiceApi["listResumeQueue"] = (accountId, opts) =>
    Effect.gen(function*() {
      const cap = Math.max(1, Math.min(100, Math.floor(opts?.limit ?? 50)))
      if (convex) {
        const states: ReadonlyArray<InteractionState> = ["resolved", "withdrawn", "viewed", "open"]
        const batches = yield* Effect.all(
          states.map((st) =>
            convex
              .query<ReadonlyArray<StoredInteractionDoc>>(
                "projectPrimitives:listAttentionInbox",
                { state: st, limit: cap },
                { actingAsAccountId: accountId }
              )
              .pipe(Effect.orElseSucceed(() => []))
          )
        )
        for (const batch of batches) {
          for (const d of batch) cacheDoc(d)
        }
      }
      return buildResumeQueueResponseForAccountDocs(memoryDocs.values(), accountId, opts)
    })

  const ackResumeDeliveryImpl: InteractionServiceApi["ackResumeDelivery"] = (
    accountId,
    interactionId,
    req,
    ctx
  ) =>
    Effect.gen(function*() {
      let existing = memoryDocs.get(interactionId) ?? null
      if (!existing && convex) {
        yield* listResumeQueueImpl(accountId, { includeConfirm: true, limit: 100 })
        existing = memoryDocs.get(interactionId) ?? null
      }
      if (!existing || existing.accountId !== accountId) {
        return yield* Effect.fail(new InteractionServiceError("Interaction not found", 404))
      }

      const existingRes = parseInteractionResolution(existing.resolutionJson)
      const isWithdrawnResume =
        existing.state === "withdrawn" && existingRes?.outcome === "withdrawn"

      if (existing.state !== "resolved" && !isWithdrawnResume) {
        if (!req?.confirmPending) {
          return yield* Effect.fail(
            new InteractionServiceError(
              "Interaction has not been resolved yet; pass confirmPending=true to confirm a pending reply",
              409
            )
          )
        }
        if (!existing.projectId) {
          return yield* Effect.fail(
            new InteractionServiceError("Interaction is missing projectId", 400)
          )
        }
        yield* resolveInteractionImpl(
          accountId,
          existing.projectId,
          interactionId,
          {
            ...(req.choiceId ? { choiceId: req.choiceId } : {}),
            ...(req.freeformText ? { freeformText: req.freeformText } : {}),
            ...(req.respondentLabel ? { respondentLabel: req.respondentLabel } : {}),
            injectIntoSession: true
          },
          ctx
        )
        existing = memoryDocs.get(interactionId) ?? existing
      }

      const { updatedDoc, buildResponse } = buildAckedInteractionUpdate(
        existing,
        accountId,
        isWithdrawnResume,
        Date.now()
      )
      yield* persistDoc(updatedDoc)
      if (updatedDoc.resolutionJson) {
        yield* persistResolution(updatedDoc)
      }
      return buildResponse(updatedDoc)
    })

  const appendAskTranscriptExchange = (input: {
    readonly accountId: string
    readonly conversationId: string
    readonly projectId?: string | undefined
    readonly teamId?: string | null | undefined
    readonly rawCommand: string
    readonly assistantSummary: string
  }) =>
    Effect.gen(function*() {
      yield* eventStore
        .ensureConversation(input.accountId, input.conversationId, {
          ...(input.projectId ? { projectId: input.projectId } : {}),
          ...(input.teamId ? { teamId: input.teamId } : {})
        })
        .pipe(Effect.ignore)
      const turnId = makeTurnId()
      yield* eventStore
        .appendEvent(input.accountId, {
          conversation: input.conversationId,
          turn: turnId,
          event: { kind: "user_message", text: input.rawCommand }
        })
        .pipe(Effect.ignore)
      yield* eventStore
        .appendEvent(input.accountId, {
          conversation: input.conversationId,
          turn: turnId,
          event: { kind: "text_delta", text: input.assistantSummary }
        })
        .pipe(Effect.ignore)
      yield* eventStore
        .appendEvent(input.accountId, {
          conversation: input.conversationId,
          turn: turnId,
          event: { kind: "completed", text: input.assistantSummary, stopReason: "end_turn" }
        })
        .pipe(Effect.ignore)
    })

  const retargetInteractionImpl: InteractionServiceApi["retargetInteraction"] = (
    accountId,
    interactionId,
    patch
  ) =>
    Effect.gen(function*() {
      yield* ensureWorkspaceAccess(accountId, patch.projectId)
      const existing = memoryDocs.get(interactionId.trim())
      if (!existing) {
        return yield* Effect.fail(new InteractionServiceError("Interaction not found", 404))
      }
      const saved = yield* persistDoc({
        ...existing,
        projectId: patch.projectId,
        ...(patch.teamId ? { teamId: patch.teamId } : {}),
        targetKind: "conversation",
        targetId: patch.targetConversationId,
        updatedMs: Date.now()
      })
      return toInteractionRecord(saved)
    })

  return {
    mode: convex ? "convex" : "memory",
    listProjectInteractions: listProjectInteractionsImpl,
    listAttentionInbox: listAttentionInboxImpl,
    createInteraction: createInteractionImpl,
    resolveInteraction: resolveInteractionImpl,
    withdrawInteraction: withdrawInteractionImpl,
    ingestExternalReply: ingestExternalReplyImpl,
    listResumeQueue: listResumeQueueImpl,
    ackResumeDelivery: ackResumeDeliveryImpl,
    retargetInteraction: retargetInteractionImpl,

    tryHandleCoordinatorSlashCommand: (accountId, projectId, rawText, opts) =>
      Effect.gen(function*() {
        const parsed = parseInteractionSlashCommand(rawText)
        if (!parsed) return null
        const bundle = yield* ensureWorkspaceAccess(accountId, projectId)
        const coordId = yield* workspaceStore
          .ensureCoordinator(accountId, projectId)
          .pipe(Effect.orElseSucceed(() => bundle.coordinatorConversationId))
        const created = yield* createInteractionImpl(
          accountId,
          projectId,
          {
            targetKind: "conversation",
            targetId: coordId,
            kind: "question",
            ...(parsed.guidance ? { prompt: parsed.guidance } : {}),
            channel: parsed.channel,
            ...(parsed.recipientRef ? { recipientRef: parsed.recipientRef } : {}),
            ...(parsed.subject ? { subject: parsed.subject } : {}),
            resumeMode: parsed.resumeMode,
            confirmTaintedSend: parsed.confirmTaintedSend
          },
          {
            origin: opts.origin,
            ...(opts.ctx?.label ? { senderLabel: opts.ctx.label } : {}),
            ...(opts.ctx?.email ? { senderEmail: opts.ctx.email } : {})
          }
        )
        const summary = formatAskDispatchSummary(created)
        yield* appendAskTranscriptExchange({
          accountId,
          conversationId: coordId,
          projectId,
          teamId: bundle.project.teamId,
          rawCommand: rawText,
          assistantSummary: summary
        })
        return {
          action: "replied_coordinator" as const,
          coordinatorConversationId: coordId,
          summary,
          spawnedThreadIds: [],
          routedThreadId: null,
          routineId: null,
          mergedPrIds: [],
          proposedPlan: null
        }
      }),

    tryHandleSessionSlashCommand: (accountId, sessionId, payload, opts) =>
      Effect.gen(function*() {
        const parsed = parseInteractionSlashCommand(payload.task)
        if (!parsed) return null
        const existingConv = yield* eventStore
          .getConversation(accountId, sessionId)
          .pipe(Effect.orElseSucceed(() => null))
        const resolvedProjectId = (payload.projectId ?? existingConv?.projectId ?? "").trim()
        if (resolvedProjectId.length === 0) return null
        const created = yield* createInteractionImpl(
          accountId,
          resolvedProjectId,
          {
            targetKind: "conversation",
            targetId: sessionId,
            kind: "question",
            ...(parsed.guidance ? { prompt: parsed.guidance } : {}),
            channel: parsed.channel,
            ...(parsed.recipientRef ? { recipientRef: parsed.recipientRef } : {}),
            ...(parsed.subject ? { subject: parsed.subject } : {}),
            resumeMode: parsed.resumeMode,
            confirmTaintedSend: parsed.confirmTaintedSend
          },
          {
            origin: opts.origin,
            ...(opts.ctx?.label ? { senderLabel: opts.ctx.label } : {}),
            ...(opts.ctx?.email ? { senderEmail: opts.ctx.email } : {})
          }
        )
        const summary = formatAskDispatchSummary(created)
        yield* appendAskTranscriptExchange({
          accountId,
          conversationId: sessionId,
          projectId: resolvedProjectId,
          teamId: payload.teamId ?? existingConv?.teamId,
          rawCommand: payload.task,
          assistantSummary: summary
        })
        return yield* hub
          .getSnapshot(sessionId, {
            accountId,
            accountKind: opts.ctx?.accountKind ?? "person"
          })
          .pipe(Effect.mapError((err) => new InteractionServiceError(err.message, err.status)))
      })
  }
}

export class InteractionService extends Context.Service<
  InteractionService,
  InteractionServiceApi
>()("openagents/InteractionService") {
  static readonly layerMemory = (options?: InteractionServiceOptions) =>
    Layer.effect(
      InteractionService,
      Effect.gen(function*() {
        const workspaceStore = yield* ProjectWorkspaceStore
        const eventStore = yield* SessionEventStore
        const hub = yield* SessionHub
        return InteractionService.of(
          makeInteractionServiceImpl({
            workspaceStore,
            eventStore,
            hub,
            options: { ...options, convexClient: options?.convexClient ?? null }
          })
        )
      })
    )

  static readonly layerFromEnv = Layer.unwrap(
    Effect.gen(function*() {
      const env = resolveConvexAdminEnv()
      if (!env) {
        return InteractionService.layerMemory()
      }
      return Layer.effect(
        InteractionService,
        Effect.gen(function*() {
          const convexClient = yield* ConvexAdminClient
          const workspaceStore = yield* ProjectWorkspaceStore
          const eventStore = yield* SessionEventStore
          const hub = yield* SessionHub
          return InteractionService.of(
            makeInteractionServiceImpl({
              workspaceStore,
              eventStore,
              hub,
              options: { convexClient }
            })
          )
        })
      ).pipe(
        Layer.provide(
          ConvexAdminClient.layer({
            convexUrl: env.convexUrl,
            deployKey: env.deployKey
          })
        )
      )
    })
  )
}
