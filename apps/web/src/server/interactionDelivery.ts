// Firm reason: 1 (Focused outbound [ASK] email/Slack delivery & wire projection helpers extracted from InteractionService.ts).
import { randomBytes } from "node:crypto"
import { Effect } from "effect"
import {
  parseInteractionDraftPayload,
  parseInteractionResolution,
  type CreateInteractionResponse,
  type InteractionChoice,
  type InteractionExternalBinding,
  type InteractionKind,
  type InteractionRecord,
  type InteractionResumeMode,
  type InteractionState,
  type InteractionTargetKind
} from "@openagentsinc/shared/interactions.ts"
import type { ConvexAdminClientApi } from "./ConvexAdminClient.ts"

export class InteractionServiceError {
  readonly _tag = "InteractionServiceError"
  readonly status: number
  readonly message: string
  constructor(message: string, status = 500) {
    this.message = message
    this.status = status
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
}

const DEFAULT_FROM_EMAIL = "OpenAgents <no-reply@openagents.com>"
const DEFAULT_RESEND_URL = "https://api.resend.com/emails"
const DEFAULT_PUBLIC_ORIGIN = "https://openagents.com"
const OUTBOUND_TIMEOUT_MS = 8_000

let fallbackProcessReplySecret: string | null = null
export const resolveProcessReplySecret = (explicit?: string | undefined): string => {
  const fromArg = (explicit ?? "").trim()
  if (fromArg.length > 0) return fromArg
  const fromEnv = (
    process.env["OA_INTERACTION_REPLY_SECRET"] ??
    process.env["OA_SYNC_JWT_SECRET"] ??
    process.env["SESSION_SECRET"] ??
    ""
  ).trim()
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
    (process.env["OA_PUBLIC_ORIGIN"] ?? "").trim() ||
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
  const resendApiKey = (
    options?.resendApiKey ??
    process.env["RESEND_API_KEY"] ??
    process.env["OA_RESEND_API_KEY"] ??
    ""
  ).trim()
  const resendApiUrl = (
    options?.resendApiUrl ??
    process.env["OA_RESEND_API_URL"] ??
    DEFAULT_RESEND_URL
  ).trim()
  const fromEmail = (
    options?.fromEmail ??
    process.env["OA_TEAM_EMAIL_FROM"] ??
    DEFAULT_FROM_EMAIL
  ).trim()
  const configuredSlackWebhook = (
    options?.slackWebhookUrl ??
    process.env["OA_SLACK_ASK_WEBHOOK_URL"] ??
    process.env["SLACK_WEBHOOK_URL"] ??
    ""
  ).trim()

  const sendResendEmail = (input: {
    readonly interactionId: string
    readonly recipient: string
    readonly subject: string
    readonly text: string
    readonly html: string
    readonly replyToken: string
  }): Effect.Effect<{
    readonly delivered: boolean
    readonly mode: "live" | "dry_run"
    readonly messageId?: string | undefined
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
    readonly recipient: string
    readonly text: string
    readonly blocks: ReadonlyArray<Record<string, unknown>>
    readonly replyToken: string
  }): Effect.Effect<{
    readonly delivered: boolean
    readonly mode: "live" | "dry_run"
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
