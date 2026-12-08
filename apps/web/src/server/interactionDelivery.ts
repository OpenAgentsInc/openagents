// Firm reason: 1 (Focused outbound [ASK] email/Slack delivery & wire projection helpers extracted from InteractionService.ts).
import { randomBytes } from "node:crypto"
import { Data, Effect, Option, Redacted } from "effect"
import {
  loadInteractionDeliveryEnvConfig,
  loadInteractionDeliveryEnvConfigEffect
} from "./ServerEnvConfig.ts"
import {
  buildInteractionConstraintRule,
  formatInteractionResumePrompt,
  formatInteractionWithdrawnPrompt,
  parseInteractionDraftPayload,
  parseInteractionResolution,
  type AckInteractionResumeResponse,
  type CreateInteractionResponse,
  type InteractionChoice,
  type InteractionContextLink,
  type InteractionDraftPayload,
  type InteractionExternalBinding,
  type InteractionKind,
  type InteractionRecord,
  type InteractionResumeDeliveryMode,
  type InteractionResumeMode,
  type InteractionResumeQueueItem,
  type InteractionResumeQueueResponse,
  type InteractionState,
  type InteractionTargetKind,
  type LocalSessionHarness
} from "@openagentsinc/shared/interactions.ts"
import type { ConvexAdminClientApi } from "./ConvexAdminClient.ts"
import { sendGmailAsk } from "./connectors/GmailAdapter.ts"

export const HS_REPLY_ALLOW = 0 as const
export const HS_REPLY_DENY_UNKNOWN_CHOICE = 1 as const
export const HS_REPLY_DENY_FREEFORM_FORBIDDEN = 2 as const
export const HS_REPLY_DENY_REASON_REQUIRED = 3 as const
export type HsReplyVerdict =
  | typeof HS_REPLY_ALLOW
  | typeof HS_REPLY_DENY_UNKNOWN_CHOICE
  | typeof HS_REPLY_DENY_FREEFORM_FORBIDDEN
  | typeof HS_REPLY_DENY_REASON_REQUIRED

/**
 * Exact TypeScript mirror of `hs_auth_validate_interaction_reply` in
 * `runtime/agent/host-safety-policy.coax` (`#authority`, 0 surviving mutants).
 */
export const validateInteractionReplyPolicy = (input: {
  readonly choiceKnown: boolean
  readonly allowFreeform: boolean
  readonly isFreeform: boolean
  readonly requireReason: boolean
  readonly reasonLen: number
}): HsReplyVerdict => {
  if (input.isFreeform) {
    if (!input.allowFreeform) {
      return HS_REPLY_DENY_FREEFORM_FORBIDDEN
    }
  } else if (!input.choiceKnown) {
    return HS_REPLY_DENY_UNKNOWN_CHOICE
  }
  if (input.requireReason && input.reasonLen <= 0) {
    return HS_REPLY_DENY_REASON_REQUIRED
  }
  return HS_REPLY_ALLOW
}

export class InteractionServiceError extends Data.TaggedError("InteractionServiceError")<{
  readonly status: number
  readonly message: string
  readonly code?: string | undefined
}> {
  constructor(message: string, status = 500, code?: string | undefined) {
    super({ message, status, ...(code !== undefined ? { code } : {}) })
  }
}

export interface RecordedAskEmail {
  readonly interactionId: string
  readonly to: string
  readonly subject: string
  readonly text: string
  readonly html: string
  readonly replyToken: string
}

export interface RecordedAskSlack {
  readonly interactionId: string
  readonly target: string
  readonly text: string
  readonly blocks: ReadonlyArray<Record<string, unknown>>
  readonly replyToken: string
}

export interface StoredInteractionDoc {
  readonly interactionId: string
  readonly projectId?: string | undefined
  readonly teamId?: string | undefined
  readonly accountId: string
  readonly recipientAccountId?: string | undefined
  readonly recipientRef?: string | undefined
  readonly targetKind: InteractionTargetKind
  readonly targetId: string
  readonly targetSubId?: string | undefined
  readonly kind: InteractionKind
  readonly state: InteractionState
  readonly title: string
  readonly prompt: string
  readonly choices: ReadonlyArray<InteractionChoice>
  readonly allowFreeform: boolean
  readonly requireReason?: boolean | undefined
  readonly contextLinks?: ReadonlyArray<InteractionContextLink> | undefined
  readonly draftPayloadJson?: string | undefined
  readonly contextArtifactId?: string | undefined
  readonly resumeMode: InteractionResumeMode
  readonly externalBindings: ReadonlyArray<InteractionExternalBinding>
  readonly primaryReplyTokenDigest?: string | undefined
  readonly resolutionJson?: string | undefined
  readonly resolvedByAccountId?: string | undefined
  readonly resolvedByLabel?: string | undefined
  readonly deadlineMs?: number | undefined
  readonly createdMs: number
  readonly updatedMs: number
  readonly resolvedMs?: number | undefined
}

export interface InteractionServiceOptions {
  readonly convexClient?: ConvexAdminClientApi | null | undefined
  readonly replyTokenSecret?: string | undefined
  readonly resendApiKey?: string | undefined
  readonly resendApiUrl?: string | undefined
  readonly fromEmail?: string | undefined
  readonly slackWebhookUrl?: string | undefined
  readonly publicOrigin?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onEmailDispatched?: ((email: RecordedAskEmail) => void) | undefined
  readonly onSlackDispatched?: ((msg: RecordedAskSlack) => void) | undefined
  readonly gmailAccessTokenProvider?: (
    accountId: string,
    projectId?: string
  ) => Effect.Effect<{ readonly accessToken: string; readonly email?: string | undefined } | null>
  readonly slackBotTokenProvider?: (
    accountId: string,
    projectId?: string
  ) => Effect.Effect<{ readonly botToken: string } | null>
}

const DEFAULT_FROM_EMAIL = "OpenAgents <no-reply@openagents.com>"
const DEFAULT_RESEND_URL = "https://api.resend.com/emails"
const DEFAULT_PUBLIC_ORIGIN = "https://openagents.com"
const OUTBOUND_TIMEOUT_MS = 8_000

let fallbackProcessReplySecret: string | null = null
export const resolveProcessReplySecret = (explicit?: string | undefined): string => {
  const fromArg = (explicit ?? "").trim()
  if (fromArg.length > 0) return fromArg
  const fromEnv = Option.getOrElse(
    Option.map(loadInteractionDeliveryEnvConfig().replySecret, Redacted.value),
    () => ""
  )
  if (fromEnv.length > 0) return fromEnv
  if (!fallbackProcessReplySecret) {
    fallbackProcessReplySecret = randomBytes(32).toString("hex")
  }
  return fallbackProcessReplySecret
}

export const resolveCleanOrigin = (
  requestOrigin?: string | undefined,
  configuredOrigin?: string | undefined
): string => {
  const candidate =
    (configuredOrigin ?? "").trim() ||
    Option.getOrElse(loadInteractionDeliveryEnvConfig().publicOrigin, () => "") ||
    (requestOrigin ?? "").trim()
  if (candidate.length > 0) {
    try {
      const parsed = new URL(candidate)
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.origin
      }
    } catch {
      // ignore invalid origin
    }
  }
  return DEFAULT_PUBLIC_ORIGIN
}

export const toInteractionRecord = (doc: StoredInteractionDoc): InteractionRecord => {
  const draft = parseInteractionDraftPayload(doc.draftPayloadJson)
  const resolution = parseInteractionResolution(doc.resolutionJson)
  const pendingExternalReply =
    doc.state !== "resolved" && doc.state !== "withdrawn" && draft?.pendingExternalReply
      ? draft.pendingExternalReply
      : undefined
  return {
    interactionId: doc.interactionId,
    ...(doc.projectId !== undefined ? { projectId: doc.projectId } : {}),
    ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
    accountId: doc.accountId,
    ...(doc.recipientAccountId !== undefined ? { recipientAccountId: doc.recipientAccountId } : {}),
    ...(doc.recipientRef !== undefined ? { recipientRef: doc.recipientRef } : {}),
    targetKind: doc.targetKind,
    targetId: doc.targetId,
    ...(doc.targetSubId !== undefined ? { targetSubId: doc.targetSubId } : {}),
    kind: doc.kind,
    state: doc.state,
    title: doc.title,
    prompt: doc.prompt,
    ...(draft?.supportingContext ? { supportingContext: draft.supportingContext } : {}),
    choices: [...doc.choices],
    allowFreeform: doc.allowFreeform,
    ...(doc.requireReason !== undefined
      ? { requireReason: doc.requireReason }
      : draft?.requireReason !== undefined
        ? { requireReason: draft.requireReason }
        : {}),
    ...(doc.contextLinks !== undefined
      ? { contextLinks: [...doc.contextLinks] }
      : draft?.contextLinks !== undefined
        ? { contextLinks: [...draft.contextLinks] }
        : {}),
    ...(doc.draftPayloadJson !== undefined ? { draftPayloadJson: doc.draftPayloadJson } : {}),
    ...(doc.contextArtifactId !== undefined ? { contextArtifactId: doc.contextArtifactId } : {}),
    resumeMode: doc.resumeMode,
    ...(draft?.localSessionBinding !== undefined
      ? { localSessionBinding: draft.localSessionBinding }
      : {}),
    externalBindings: [...doc.externalBindings],
    hasPendingExternalReply: Boolean(pendingExternalReply),
    ...(pendingExternalReply !== undefined ? { pendingExternalReply } : {}),
    ...(resolution !== null ? { resolution } : {}),
    ...(doc.resolvedByAccountId !== undefined
      ? { resolvedByAccountId: doc.resolvedByAccountId }
      : {}),
    ...(doc.resolvedByLabel !== undefined ? { resolvedByLabel: doc.resolvedByLabel } : {}),
    ...(doc.deadlineMs !== undefined ? { deadlineMs: doc.deadlineMs } : {}),
    createdMs: doc.createdMs,
    updatedMs: doc.updatedMs,
    ...(doc.resolvedMs !== undefined ? { resolvedMs: doc.resolvedMs } : {})
  }
}

export const countOpenAndReplyReady = (
  records: ReadonlyArray<InteractionRecord>
): { readonly openCount: number; readonly replyReadyCount: number } => {
  let openCount = 0
  let replyReadyCount = 0
  for (const rec of records) {
    if (rec.state === "open" || rec.state === "viewed" || rec.state === "draft") {
      openCount += 1
    }
    if (rec.hasPendingExternalReply) {
      replyReadyCount += 1
    }
  }
  return { openCount, replyReadyCount }
}

export const isOpenLikeState = (state: InteractionState): boolean =>
  state === "open" || state === "viewed" || state === "draft"

export const formatAskDispatchSummary = (created: CreateInteractionResponse): string => {
  const ixn = created.interaction
  const deliv = created.delivery
  const channelNote =
    deliv.mode === "held_tainted"
      ? `Held as draft (session contains untrusted external content — confirm send in Overview)`
      : deliv.channel === "in_app"
        ? `Added to Project Attention Inbox`
        : deliv.delivered
          ? `Dispatched via ${deliv.channel} to **${deliv.recipient}**`
          : `Prepared \`[ASK]\` ${deliv.channel} digest for **${deliv.recipient}** (${deliv.mode})`
  const optionsList = ixn.choices
    .map((c, idx) => `${idx + 1}. ${c.label}${c.recommended ? " *(Recommended)*" : ""}`)
    .join("\n")
  return [
    `**Created Ask \`${ixn.interactionId}\`** — ${ixn.title}`,
    channelNote,
    optionsList ? `\n${optionsList}` : "",
    `\nResume policy: \`${ixn.resumeMode}\` (replies correlate back to this session).`
  ]
    .filter((s) => s.length > 0)
    .join("\n")
}

export const makeInteractionDeliveryTransport = (options?: InteractionServiceOptions) => {
  const fetchFn = options?.fetchImpl ?? fetch
  const envCfg = loadInteractionDeliveryEnvConfig()
  const resendApiKey = (
    options?.resendApiKey ??
    Option.getOrElse(Option.map(envCfg.resendApiKey, Redacted.value), () => "")
  ).trim()
  const resendApiUrl = (
    options?.resendApiUrl ??
    Option.getOrElse(envCfg.resendApiUrl, () => DEFAULT_RESEND_URL)
  ).trim()
  const fromEmail = (
    options?.fromEmail ??
    Option.getOrElse(envCfg.teamEmailFrom, () => DEFAULT_FROM_EMAIL)
  ).trim()
  const configuredSlackWebhook = (
    options?.slackWebhookUrl ??
    Option.getOrElse(Option.map(envCfg.slackWebhookUrl, Redacted.value), () => "")
  ).trim()

  const sendResendEmail = (input: {
    readonly interactionId: string
    readonly accountId?: string | undefined
    readonly projectId?: string | undefined
    readonly recipient: string
    readonly subject: string
    readonly text: string
    readonly html: string
    readonly replyToken: string
  }): Effect.Effect<{
    readonly delivered: boolean
    readonly mode: "live" | "dry_run"
    readonly messageId?: string | undefined
    readonly threadId?: string | undefined
    readonly error?: string | undefined
  }> =>
    Effect.gen(function*() {
      options?.onEmailDispatched?.({
        interactionId: input.interactionId,
        to: input.recipient,
        subject: input.subject,
        text: input.text,
        html: input.html,
        replyToken: input.replyToken
      })

      // Prefer the user's connected Gmail account (gmail.compose) over generic Resend when available (#14491).
      if (options?.gmailAccessTokenProvider && input.accountId) {
        const gmailCred = yield* options
          .gmailAccessTokenProvider(input.accountId, input.projectId)
          .pipe(Effect.catch(() => Effect.succeed(null)))
        if (gmailCred && gmailCred.accessToken.trim().length > 0) {
          const sent = yield* sendGmailAsk(
            {
              accessToken: gmailCred.accessToken,
              to: input.recipient,
              subject: input.subject,
              text: input.text,
              html: input.html,
              interactionId: input.interactionId,
              ...(gmailCred.email ? { fromEmail: gmailCred.email } : {})
            },
            fetchFn
          )
          if (sent.delivered) {
            return {
              delivered: true,
              mode: "live" as const,
              ...(sent.messageId ? { messageId: sent.messageId } : {}),
              ...(sent.threadId ? { threadId: sent.threadId } : {})
            }
          }
        }
      }

      if (resendApiKey.length === 0) {
        return { delivered: false, mode: "dry_run" as const }
      }

      return yield* Effect.tryPromise({
        try: async () => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), OUTBOUND_TIMEOUT_MS)
          try {
            const res = await fetchFn(resendApiUrl, {
              method: "POST",
              headers: {
                authorization: `Bearer ${resendApiKey}`,
                "content-type": "application/json",
                accept: "application/json"
              },
              body: JSON.stringify({
                from: fromEmail,
                to: [input.recipient],
                subject: input.subject,
                text: input.text,
                html: input.html,
                headers: {
                  "X-OpenAgents-Interaction-Id": input.interactionId
                }
              }),
              signal: controller.signal
            })
            if (!res.ok) {
              const errBody = await res.text().catch(() => "")
              return {
                delivered: false,
                mode: "live" as const,
                error: `Resend HTTP ${res.status}: ${errBody.slice(0, 200)}`
              }
            }
            const json = (await res.json().catch(() => ({}))) as { readonly id?: unknown }
            const messageId = typeof json.id === "string" ? json.id : undefined
            return {
              delivered: true,
              mode: "live" as const,
              ...(messageId ? { messageId } : {})
            }
          } finally {
            clearTimeout(timer)
          }
        },
        catch: (err) => ({
          delivered: false,
          mode: "live" as const,
          error: err instanceof Error ? err.message : String(err)
        })
      }).pipe(Effect.catch((fallback) => Effect.succeed(fallback)))
    })

  const sendSlackAsk = (input: {
    readonly interactionId: string
    readonly accountId?: string | undefined
    readonly projectId?: string | undefined
    readonly recipient: string
    readonly text: string
    readonly blocks: ReadonlyArray<Record<string, unknown>>
    readonly replyToken: string
  }): Effect.Effect<{
    readonly delivered: boolean
    readonly mode: "live" | "dry_run"
    readonly messageId?: string | undefined
    readonly threadId?: string | undefined
    readonly error?: string | undefined
  }> =>
    Effect.gen(function*() {
      options?.onSlackDispatched?.({
        interactionId: input.interactionId,
        target: input.recipient,
        text: input.text,
        blocks: input.blocks,
        replyToken: input.replyToken
      })

      // Prefer the team's connected Slack Bot API (chat.postMessage + DM lookup) over static webhook (#14491).
      const liveEnvCfg = yield* loadInteractionDeliveryEnvConfigEffect()
      const envBotToken = Option.getOrElse(
        Option.map(liveEnvCfg.slackBotToken, Redacted.value),
        () => ""
      )
      const botCred =
        options?.slackBotTokenProvider && input.accountId
          ? yield* options
              .slackBotTokenProvider(input.accountId, input.projectId)
              .pipe(Effect.catch(() => Effect.succeed(null)))
          : envBotToken.length > 0
            ? { botToken: envBotToken }
            : null
      if (botCred && botCred.botToken.trim().length > 0 && !/^https:\/\/hooks\.slack\.com\//i.test(input.recipient)) {
        const botSent = yield* Effect.tryPromise({
          try: async () => {
            let channelTarget = input.recipient.trim().replace(/^#/, "")
            if (channelTarget.includes("@") && channelTarget.includes(".")) {
              const lookupRes = await fetchFn(
                `https://slack.com/api/users.lookupByEmail?email=${encodeURIComponent(channelTarget)}`,
                {
                  method: "GET",
                  headers: { authorization: `Bearer ${botCred.botToken}` },
                  signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS)
                }
              )
              const lookupJson = (await lookupRes.json().catch(() => ({}))) as {
                readonly ok?: boolean
                readonly user?: { readonly id?: string }
              }
              if (lookupJson.ok && lookupJson.user?.id) {
                const dmRes = await fetchFn("https://slack.com/api/conversations.open", {
                  method: "POST",
                  headers: {
                    authorization: `Bearer ${botCred.botToken}`,
                    "content-type": "application/json"
                  },
                  body: JSON.stringify({ users: lookupJson.user.id }),
                  signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS)
                })
                const dmJson = (await dmRes.json().catch(() => ({}))) as {
                  readonly ok?: boolean
                  readonly channel?: { readonly id?: string }
                }
                if (dmJson.ok && dmJson.channel?.id) {
                  channelTarget = dmJson.channel.id
                }
              }
            }
            const postRes = await fetchFn("https://slack.com/api/chat.postMessage", {
              method: "POST",
              headers: {
                authorization: `Bearer ${botCred.botToken}`,
                "content-type": "application/json"
              },
              body: JSON.stringify({
                channel: channelTarget,
                text: input.text,
                blocks: input.blocks
              }),
              signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS)
            })
            const postJson = (await postRes.json().catch(() => ({}))) as {
              readonly ok?: boolean
              readonly channel?: string
              readonly ts?: string
              readonly error?: string
            }
            if (postRes.ok && postJson.ok && postJson.ts) {
              const ch = postJson.channel ?? channelTarget
              return {
                delivered: true,
                mode: "live" as const,
                messageId: postJson.ts,
                threadId: `${ch}:${postJson.ts}`
              }
            }
            return {
              delivered: false,
              mode: "live" as const,
              error: `Slack chat.postMessage failed: ${postJson.error ?? postRes.status}`
            }
          },
          catch: (err) => ({
            delivered: false,
            mode: "live" as const,
            error: err instanceof Error ? err.message : String(err)
          })
        }).pipe(Effect.catch((fallback) => Effect.succeed(fallback)))
        if (botSent.delivered) return botSent
      }

      const targetWebhook = /^https:\/\/hooks\.slack\.com\//i.test(input.recipient)
        ? input.recipient
        : configuredSlackWebhook

      if (targetWebhook.length === 0) {
        return { delivered: false, mode: "dry_run" as const }
      }

      return yield* Effect.tryPromise({
        try: async () => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), OUTBOUND_TIMEOUT_MS)
          try {
            const res = await fetchFn(targetWebhook, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                text: input.text,
                blocks: input.blocks
              }),
              signal: controller.signal
            })
            if (!res.ok) {
              const errBody = await res.text().catch(() => "")
              return {
                delivered: false,
                mode: "live" as const,
                error: `Slack webhook HTTP ${res.status}: ${errBody.slice(0, 200)}`
              }
            }
            return { delivered: true, mode: "live" as const }
          } finally {
            clearTimeout(timer)
          }
        },
        catch: (err) => ({
          delivered: false,
          mode: "live" as const,
          error: err instanceof Error ? err.message : String(err)
        })
      }).pipe(Effect.catch((fallback) => Effect.succeed(fallback)))
    })

  return { sendResendEmail, sendSlackAsk }
}

export const buildKindFilterSet = (opts?: {
  readonly kind?: InteractionKind | undefined
  readonly kinds?: ReadonlyArray<InteractionKind> | undefined
}): ReadonlySet<InteractionKind> | null => {
  const out = new Set<InteractionKind>()
  if (opts?.kind) out.add(opts.kind)
  if (opts?.kinds) {
    for (const k of opts.kinds) out.add(k)
  }
  return out.size > 0 ? out : null
}

export const buildResumeQueueResponseForAccountDocs = (
  docs: Iterable<StoredInteractionDoc>,
  accountId: string,
  opts?: {
    readonly harness?: LocalSessionHarness | undefined
    readonly localSessionId?: string | undefined
    readonly cwd?: string | undefined
    readonly includeConfirm?: boolean | undefined
    readonly limit?: number | undefined
  }
): InteractionResumeQueueResponse => {
  const cap = Math.max(1, Math.min(100, Math.floor(opts?.limit ?? 50)))
  const includeConfirm = opts?.includeConfirm ?? true
  const items: Array<InteractionResumeQueueItem> = []
  const sortedDocs = [...docs]
    .filter((d) => d.accountId === accountId)
    .sort((a, b) => b.updatedMs - a.updatedMs)

  for (const doc of sortedDocs) {
    const rec = toInteractionRecord(doc)
    const draft = parseInteractionDraftPayload(doc.draftPayloadJson)
    const binding = rec.localSessionBinding

    if (rec.state === "withdrawn" && rec.resolution?.outcome === "withdrawn") {
      if (binding) {
        if (binding.resumeAckedAtMs !== undefined) continue
        if (opts?.harness && binding.harness !== opts.harness) continue
        if (opts?.localSessionId && binding.localSessionId !== opts.localSessionId) continue
        if (opts?.cwd && binding.cwd && binding.cwd !== opts.cwd) continue
      } else if (draft?.withdrawResumePending && draft.withdrawResumeAckedAtMs === undefined) {
        if (opts?.harness) continue
        if (opts?.localSessionId && opts.localSessionId !== rec.targetId) continue
        if (opts?.cwd) continue
      } else {
        continue
      }
      const resumePrompt = formatInteractionWithdrawnPrompt(doc, {
        respondentLabel: rec.resolution.respondentLabel,
        ...(rec.resolution.reason ? { reason: rec.resolution.reason } : {})
      })
      items.push({
        interaction: rec,
        deliveryMode: "auto_inject",
        outcome: "withdrawn",
        ...(rec.resolution.reason ? { withdrawReason: rec.resolution.reason } : {}),
        resumePrompt,
        appliedConstraintRule:
          rec.resolution.appliedConstraintRule ??
          `[Withdrawn ${doc.interactionId}] ${doc.title} (outcome=withdrawn)`,
        respondentLabel: rec.resolution.respondentLabel
      })
      if (items.length >= cap) break
      continue
    }

    if (!binding || binding.resumeAckedAtMs !== undefined) continue
    if (opts?.harness && binding.harness !== opts.harness) continue
    if (opts?.localSessionId && binding.localSessionId !== opts.localSessionId) continue
    if (opts?.cwd && binding.cwd && binding.cwd !== opts.cwd) continue

    if (rec.state === "resolved" && rec.resolution) {
      const deliveryMode: InteractionResumeDeliveryMode =
        rec.resumeMode === "auto" ? "auto_inject" : "confirm_ready"
      if (deliveryMode === "confirm_ready" && !includeConfirm) continue
      const resumePrompt = formatInteractionResumePrompt(doc, {
        channel: rec.resolution.channel,
        respondentLabel: rec.resolution.respondentLabel,
        ...(rec.resolution.choiceLabel ? { choiceLabel: rec.resolution.choiceLabel } : {}),
        ...(rec.resolution.freeformText ? { freeformText: rec.resolution.freeformText } : {})
      })
      items.push({
        interaction: rec,
        deliveryMode,
        outcome: "resolved",
        resumePrompt,
        appliedConstraintRule:
          rec.resolution.appliedConstraintRule ??
          buildInteractionConstraintRule(doc, {
            channel: rec.resolution.channel,
            respondentLabel: rec.resolution.respondentLabel,
            ...(rec.resolution.choiceLabel ? { choiceLabel: rec.resolution.choiceLabel } : {}),
            ...(rec.resolution.freeformText ? { freeformText: rec.resolution.freeformText } : {})
          }),
        respondentLabel: rec.resolution.respondentLabel
      })
    } else if (includeConfirm && rec.hasPendingExternalReply && rec.pendingExternalReply) {
      const pending = rec.pendingExternalReply
      const resumePrompt = formatInteractionResumePrompt(doc, {
        channel: pending.channel,
        respondentLabel: pending.respondentLabel,
        ...(pending.choiceLabel ? { choiceLabel: pending.choiceLabel } : {}),
        ...(pending.freeformText ? { freeformText: pending.freeformText } : {})
      })
      const appliedConstraintRule = buildInteractionConstraintRule(doc, {
        channel: pending.channel,
        respondentLabel: pending.respondentLabel,
        ...(pending.choiceLabel ? { choiceLabel: pending.choiceLabel } : {}),
        ...(pending.freeformText ? { freeformText: pending.freeformText } : {})
      })
      items.push({
        interaction: rec,
        deliveryMode: "confirm_ready",
        resumePrompt,
        appliedConstraintRule,
        respondentLabel: pending.respondentLabel
      })
    }

    if (items.length >= cap) break
  }

  let autoInjectCount = 0
  let confirmReadyCount = 0
  for (const item of items) {
    if (item.deliveryMode === "auto_inject") autoInjectCount += 1
    else confirmReadyCount += 1
  }
  return { items, autoInjectCount, confirmReadyCount }
}

export const buildAckedInteractionUpdate = (
  existing: StoredInteractionDoc,
  accountId: string,
  isWithdrawnResume: boolean,
  nowMs: number
): {
  readonly updatedDoc: StoredInteractionDoc
  readonly buildResponse: (savedDoc: StoredInteractionDoc) => AckInteractionResumeResponse
} => {
  const draft = parseInteractionDraftPayload(existing.draftPayloadJson) ?? {}
  const prevBinding = draft.localSessionBinding
  const nextDraft: InteractionDraftPayload = {
    ...draft,
    ...(isWithdrawnResume ? { withdrawResumeAckedAtMs: nowMs } : {}),
    ...(prevBinding
      ? {
          localSessionBinding: {
            ...prevBinding,
            resumeAckedAtMs: nowMs
          }
        }
      : {})
  }
  const nextBindings = existing.externalBindings.map((b) =>
    b.channel === "mcp_push"
      ? { ...b, deliveryStatus: "sent" as const, deliveredAtMs: nowMs }
      : b
  )
  const updatedDoc: StoredInteractionDoc = {
    ...existing,
    draftPayloadJson: JSON.stringify(nextDraft),
    externalBindings: nextBindings,
    updatedMs: nowMs
  }
  const buildResponse = (savedDoc: StoredInteractionDoc): AckInteractionResumeResponse => {
    const finalRec = toInteractionRecord(savedDoc)
    const resInfo = finalRec.resolution
    const respondentLabel = resInfo?.respondentLabel ?? accountId
    const resumePrompt =
      resInfo?.outcome === "withdrawn"
        ? formatInteractionWithdrawnPrompt(savedDoc, {
            respondentLabel,
            ...(resInfo.reason ? { reason: resInfo.reason } : {})
          })
        : formatInteractionResumePrompt(savedDoc, {
            channel: resInfo?.channel ?? "in_app",
            respondentLabel,
            ...(resInfo?.choiceLabel ? { choiceLabel: resInfo.choiceLabel } : {}),
            ...(resInfo?.freeformText ? { freeformText: resInfo.freeformText } : {})
          })
    const appliedConstraintRule =
      resInfo?.appliedConstraintRule ??
      buildInteractionConstraintRule(savedDoc, {
        channel: resInfo?.channel ?? "in_app",
        respondentLabel,
        ...(resInfo?.choiceLabel ? { choiceLabel: resInfo.choiceLabel } : {}),
        ...(resInfo?.freeformText ? { freeformText: resInfo.freeformText } : {})
      })
    return {
      interaction: finalRec,
      ackedAtMs: nowMs,
      resumePrompt,
      appliedConstraintRule
    }
  }
  return { updatedDoc, buildResponse }
}
