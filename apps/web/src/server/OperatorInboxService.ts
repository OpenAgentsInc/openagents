// Effect v4.2.0 Operator Dedicated Email Inbox Service (Phase O1 #14563).
// Enforces fail-closed HMAC webhook verification, SPF/DKIM taint tagging,
// Cache.make RFC Message-ID dedup, In-Reply-To session threading, outbound external
// approval gating, and ApiHttpClient Resend delivery with Config.Redacted secrets.
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto"
import {
  Cache,
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Ref,
  Schema,
  Semaphore
} from "effect"
import { ApiHttpClient } from "@openagentsinc/shared/effect-http-client.ts"
import {
  InboundOperatorEmailWebhookPayload,
  OperatorInboxError,
  type ApproveOperatorEmailRequest,
  type OperatorInboxMessageRecord,
  type OperatorOutboundApprovalRecord,
  type SendOperatorEmailRequest
} from "@openagentsinc/shared/operator-roles.ts"
import { OperatorRoleService } from "./OperatorRoleService.ts"
import {
  loadOperatorServerEnvConfigEffect,
  type OperatorServerEnvConfig
} from "./ServerEnvConfig.ts"

const MESSAGE_ID_DEDUP_CAPACITY = 4_096
const MESSAGE_ID_DEDUP_TTL = Duration.hours(24)
const RESEND_TIMEOUT_MS = 8_000

const ResendEmailResponseSchema = Schema.Struct({
  id: Schema.String
})

const decodeInboundPayloadJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(InboundOperatorEmailWebhookPayload)
)

const extractDomain = (email: string): string => {
  const clean = email.trim().toLowerCase()
  const bracketMatch = /<([^>]+)>/.exec(clean)
  const addr = bracketMatch && bracketMatch[1] ? bracketMatch[1] : clean
  const at = addr.lastIndexOf("@")
  return at >= 0 ? addr.slice(at + 1).trim() : ""
}

const normalizeRfcMessageId = (raw: string): string => raw.trim().toLowerCase()

export const signOperatorEmailWebhook = (
  secret: string,
  rawBody: string,
  timestampHeader?: string | undefined
): string => {
  const payload = timestampHeader ? `${timestampHeader}.${rawBody}` : rawBody
  const digest = createHmac("sha256", secret).update(payload, "utf8").digest("hex")
  return `v1=${digest}`
}

const verifyWebhookSignature = (
  secret: Redacted.Redacted<string>,
  rawBody: string,
  signatureHeader: string | undefined,
  timestampHeader?: string | undefined
): boolean => {
  if (!signatureHeader) return false
  const cleaned = signatureHeader.trim()
  const providedHex = cleaned.startsWith("v1=") ? cleaned.slice(3) : cleaned
  if (providedHex.length !== 64 || !/^[0-9a-fA-F]{64}$/.test(providedHex)) {
    return false
  }
  const payload = timestampHeader ? `${timestampHeader}.${rawBody}` : rawBody
  const expected = createHmac("sha256", Redacted.value(secret)).update(payload, "utf8").digest()
  const got = Buffer.from(providedHex, "hex")
  if (got.length !== expected.length) return false
  return timingSafeEqual(got, expected)
}

export interface IngestInboundEmailResult {
  readonly duplicate: boolean
  readonly message: OperatorInboxMessageRecord | null
}

export interface SendOutboundEmailResult {
  readonly mode: "live" | "dry_run" | "pending_approval"
  readonly message: OperatorInboxMessageRecord | null
  readonly approval: OperatorOutboundApprovalRecord | null
}

export interface OperatorInboxServiceApi {
  readonly ingestInboundWebhook: (input: {
    readonly rawBody: string
    readonly signatureHeader: string | undefined
    readonly timestampHeader?: string | undefined
  }) => Effect.Effect<IngestInboundEmailResult, OperatorInboxError>
  readonly sendOrQueueOutboundEmail: (
    teamId: string,
    operatorId: string,
    req: SendOperatorEmailRequest
  ) => Effect.Effect<SendOutboundEmailResult, OperatorInboxError>
  readonly approveOutboundEmail: (
    teamId: string,
    operatorId: string,
    approvalId: string,
    edits?: ApproveOperatorEmailRequest | undefined
  ) => Effect.Effect<
    {
      readonly approval: OperatorOutboundApprovalRecord
      readonly message: OperatorInboxMessageRecord
    },
    OperatorInboxError
  >
  readonly rejectOutboundEmail: (
    teamId: string,
    operatorId: string,
    approvalId: string
  ) => Effect.Effect<OperatorOutboundApprovalRecord, OperatorInboxError>
  readonly listMessages: (
    teamId: string,
    operatorId: string
  ) => Effect.Effect<ReadonlyArray<OperatorInboxMessageRecord>>
  readonly listPendingApprovals: (
    teamId: string,
    operatorId: string
  ) => Effect.Effect<ReadonlyArray<OperatorOutboundApprovalRecord>>
}

export class OperatorInboxService extends Context.Service<
  OperatorInboxService,
  OperatorInboxServiceApi
>()("openagents/OperatorInboxService") {
  static readonly makeLayer = (opts?: {
    readonly config?: OperatorServerEnvConfig | undefined
  }): Layer.Layer<OperatorInboxService, never, OperatorRoleService | ApiHttpClient> =>
    Layer.effect(
      OperatorInboxService,
      Effect.gen(function*() {
        const roles = yield* OperatorRoleService
        const http = yield* ApiHttpClient
        const config = opts?.config ?? (yield* loadOperatorServerEnvConfigEffect())

        // Bounded TTL RFC Message-ID deduplication cache honoring Effect Clock / TestClock
        const dedupCache = yield* Cache.make<string, true>({
          capacity: MESSAGE_ID_DEDUP_CAPACITY,
          timeToLive: MESSAGE_ID_DEDUP_TTL,
          lookup: () => Effect.succeed(true as const)
        })

        const messagesRef = yield* Ref.make<ReadonlyArray<OperatorInboxMessageRecord>>([])
        const threadSessionRef = yield* Ref.make<ReadonlyMap<string, string>>(new Map())
        const approvalsRef = yield* Ref.make<ReadonlyMap<string, OperatorOutboundApprovalRecord>>(
          new Map()
        )
        const writeLock = yield* Semaphore.make(1)

        const resolveSessionForThread = Effect.fn("OperatorInboxService.resolveSessionForThread")(
          function*(
            operatorId: string,
            rfcMessageId: string,
            inReplyTo: string | undefined,
            references: ReadonlyArray<string>
          ) {
            const map = yield* Ref.get(threadSessionRef)
            const candidates = [
              ...(inReplyTo ? [normalizeRfcMessageId(inReplyTo)] : []),
              ...references.map(normalizeRfcMessageId),
              normalizeRfcMessageId(rfcMessageId)
            ].filter((v) => v.length > 0)

            let sessionId: string | undefined
            for (const cand of candidates) {
              const existing = map.get(`${operatorId}:${cand}`)
              if (existing) {
                sessionId = existing
                break
              }
            }
            if (!sessionId) {
              sessionId = `sesn_${randomUUID().replace(/-/g, "").slice(0, 12)}`
            }
            yield* Ref.update(threadSessionRef, (current) => {
              const next = new Map(current)
              for (const cand of candidates) {
                next.set(`${operatorId}:${cand}`, sessionId)
              }
              return next
            })
            return sessionId
          }
        )

        const dispatchResendDelivery = Effect.fn("OperatorInboxService.dispatchResendDelivery")(
          function*(input: {
            readonly fromAddress: string
            readonly fromDisplayName: string
            readonly toAddresses: ReadonlyArray<string>
            readonly ccAddresses: ReadonlyArray<string>
            readonly subject: string
            readonly textBody: string
            readonly inReplyTo?: string | undefined
            readonly references: ReadonlyArray<string>
          }) {
            if (Option.isNone(config.resendApiKey)) {
              return {
                deliveryMode: "dry_run" as const,
                providerMessageId: null
              }
            }
            const headers: Record<string, string> = {
              Authorization: `Bearer ${Redacted.value(config.resendApiKey.value)}`,
              "Content-Type": "application/json"
            }
            const extraEmailHeaders: Record<string, string> = {}
            if (input.inReplyTo) {
              extraEmailHeaders["In-Reply-To"] = input.inReplyTo
            }
            if (input.references.length > 0) {
              extraEmailHeaders["References"] = input.references.join(" ")
            }
            const response = yield* http
              .requestJson(
                {
                  method: "POST",
                  url: config.resendApiUrl,
                  headers,
                  timeoutMs: RESEND_TIMEOUT_MS,
                  retries: 2,
                  jsonBody: {
                    from: `${input.fromDisplayName} <${input.fromAddress}>`,
                    to: [...input.toAddresses],
                    ...(input.ccAddresses.length > 0 ? { cc: [...input.ccAddresses] } : {}),
                    subject: input.subject,
                    text: input.textBody,
                    ...(Object.keys(extraEmailHeaders).length > 0
                      ? { headers: extraEmailHeaders }
                      : {})
                  }
                },
                ResendEmailResponseSchema
              )
              .pipe(
                Effect.mapError(
                  (err) =>
                    new OperatorInboxError({
                      code: "resend_delivery_failed",
                      status: 502,
                      message: `Resend delivery failed (HTTP ${err.status ?? "network"}): ${err.message}`
                    })
                )
              )
            return {
              deliveryMode: "live" as const,
              providerMessageId: response.id
            }
          }
        )

        const ingestInboundWebhook = Effect.fn("OperatorInboxService.ingestInboundWebhook")(
          function*(input: {
            readonly rawBody: string
            readonly signatureHeader: string | undefined
            readonly timestampHeader?: string | undefined
          }) {
            // Fail-closed cryptographic HMAC verification
            if (
              Option.isNone(config.inboundWebhookSecret) ||
              !verifyWebhookSignature(
                config.inboundWebhookSecret.value,
                input.rawBody,
                input.signatureHeader,
                input.timestampHeader
              )
            ) {
              yield* Effect.logWarning("Rejected operator inbound email webhook: invalid HMAC signature")
              return yield* Effect.fail(
                new OperatorInboxError({
                  code: "invalid_webhook_signature",
                  status: 401,
                  message: "Invalid or missing operator inbound email webhook HMAC signature."
                })
              )
            }

            const payload = yield* decodeInboundPayloadJson(input.rawBody).pipe(
              Effect.mapError(
                () =>
                  new OperatorInboxError({
                    code: "invalid_payload",
                    status: 400,
                    message: "Invalid inbound operator email JSON payload."
                  })
              )
            )

            const normalizedMsgId = normalizeRfcMessageId(payload.messageId)
            if (normalizedMsgId.length === 0) {
              return yield* Effect.fail(
                new OperatorInboxError({
                  code: "invalid_payload",
                  status: 400,
                  message: "Inbound email requires non-empty RFC Message-ID."
                })
              )
            }

            return yield* writeLock.withPermits(1)(
              Effect.gen(function*() {
                const alreadySeen = yield* Cache.has(dedupCache, normalizedMsgId)
                if (alreadySeen) {
                  yield* Effect.logInfo("Deduplicated inbound operator email by RFC Message-ID").pipe(
                    Effect.annotateLogs({ rfcMessageId: normalizedMsgId })
                  )
                  return { duplicate: true, message: null } satisfies IngestInboundEmailResult
                }

                let matchedOperator = null
                for (const recipient of payload.to) {
                  const found = yield* roles.findOperatorByEmail(recipient)
                  if (found) {
                    matchedOperator = found
                    break
                  }
                }
                if (!matchedOperator || !matchedOperator.inbox) {
                  return yield* Effect.fail(
                    new OperatorInboxError({
                      code: "not_found",
                      status: 404,
                      message: "No active Operator inbox matched any recipient address."
                    })
                  )
                }

                const inbox = matchedOperator.inbox
                const senderDomain = extractDomain(payload.from)
                const inboxDomain = extractDomain(inbox.emailAddress)
                const allowlisted = new Set(inbox.allowlistedDomains.map((d) => d.trim().toLowerCase()))
                const isInternalDomain = senderDomain.length > 0 && senderDomain === inboxDomain
                const isAllowlistedDomain = isInternalDomain || allowlisted.has(senderDomain)

                if (inbox.allowedInboundPolicy === "team_domain_only" && !isInternalDomain) {
                  return yield* Effect.fail(
                    new OperatorInboxError({
                      code: "inbound_policy_denied",
                      status: 403,
                      message: `Inbound email from domain "${senderDomain}" denied by team_domain_only policy.`
                    })
                  )
                }
                if (inbox.allowedInboundPolicy === "allowlisted_domains" && !isAllowlistedDomain) {
                  return yield* Effect.fail(
                    new OperatorInboxError({
                      code: "inbound_policy_denied",
                      status: 403,
                      message: `Inbound email from domain "${senderDomain}" is not in Operator allowlistedDomains.`
                    })
                  )
                }

                const spfResult = payload.spf ?? "none"
                const dkimResult = payload.dkim ?? "none"
                // Spec §3.4: Messages failing SPF/DKIM or arriving from external domains are automatically tainted.
                const authPassed = spfResult === "pass" && dkimResult === "pass"
                const tainted = !authPassed || !isInternalDomain

                const nowMs = yield* Clock.currentTimeMillis
                const references = payload.references ?? []
                const linkedSessionId = yield* resolveSessionForThread(
                  matchedOperator.operatorId,
                  normalizedMsgId,
                  payload.inReplyTo,
                  references
                )

                const record: OperatorInboxMessageRecord = {
                  messageId: `oim_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
                  rfcMessageId: normalizedMsgId,
                  operatorId: matchedOperator.operatorId,
                  teamId: matchedOperator.teamId,
                  direction: "inbound",
                  fromAddress: payload.from.trim(),
                  toAddresses: [...payload.to],
                  ccAddresses: [...(payload.cc ?? [])],
                  subject: payload.subject.trim(),
                  textBody: payload.text,
                  ...(payload.inReplyTo ? { inReplyTo: payload.inReplyTo } : {}),
                  references: [...references],
                  linkedSessionId,
                  spfResult,
                  dkimResult,
                  tainted,
                  createdMs: nowMs
                }

                yield* Cache.set(dedupCache, normalizedMsgId, true as const)
                yield* Ref.update(messagesRef, (items) => [...items, record])

                yield* Effect.logInfo("Ingested operator inbound email").pipe(
                  Effect.annotateLogs({
                    teamId: matchedOperator.teamId,
                    operatorId: matchedOperator.operatorId,
                    linkedSessionId,
                    tainted,
                    spfResult,
                    dkimResult
                  })
                )

                return { duplicate: false, message: record } satisfies IngestInboundEmailResult
              })
            )
          }
        )

        const sendOrQueueOutboundEmail = Effect.fn("OperatorInboxService.sendOrQueueOutboundEmail")(
          function*(teamId: string, operatorId: string, req: SendOperatorEmailRequest) {
            const operator = yield* roles.getOperator(teamId, operatorId).pipe(
              Effect.mapError(
                (err) =>
                  new OperatorInboxError({
                    code: err.code === "not_found" ? "not_found" : "invalid_payload",
                    status: err.status,
                    message: err.message
                  })
              )
            )
            if (!operator.inbox || !operator.inbox.enabled) {
              return yield* Effect.fail(
                new OperatorInboxError({
                  code: "not_found",
                  status: 404,
                  message: `Operator ${operatorId} does not have an enabled email inbox.`
                })
              )
            }
            const inbox = operator.inbox
            const allRecipients = [...req.toAddresses, ...(req.ccAddresses ?? [])]
            if (allRecipients.length === 0) {
              return yield* Effect.fail(
                new OperatorInboxError({
                  code: "invalid_payload",
                  status: 400,
                  message: "Outbound email requires at least one recipient address."
                })
              )
            }

            const inboxDomain = extractDomain(inbox.emailAddress)
            const allowlisted = new Set(inbox.allowlistedDomains.map((d) => d.trim().toLowerCase()))
            const externalRecipients = allRecipients.filter((addr) => {
              const dom = extractDomain(addr)
              return dom.length === 0 || dom !== inboxDomain
            })
            const hasExternal = externalRecipients.length > 0
            const hasUnallowlistedExternal = externalRecipients.some(
              (addr) => !allowlisted.has(extractDomain(addr))
            )

            if (hasExternal && inbox.allowedOutboundPolicy === "internal_only") {
              return yield* Effect.fail(
                new OperatorInboxError({
                  code: "outbound_external_forbidden",
                  status: 403,
                  message: `Outbound email to external recipients is forbidden by internal_only policy.`
                })
              )
            }

            const needsApproval =
              (hasExternal && inbox.allowedOutboundPolicy === "approval_for_external") ||
              (hasUnallowlistedExternal && inbox.allowedOutboundPolicy === "allowlisted_external")

            const nowMs = yield* Clock.currentTimeMillis
            return yield* writeLock.withPermits(1)(
              Effect.gen(function*() {
                if (needsApproval) {
                  const approval: OperatorOutboundApprovalRecord = {
                    approvalId: `oap_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
                    operatorId,
                    teamId,
                    toAddresses: [...req.toAddresses],
                    ccAddresses: [...(req.ccAddresses ?? [])],
                    subject: req.subject.trim(),
                    textBody: req.textBody,
                    ...(req.inReplyTo ? { inReplyTo: req.inReplyTo } : {}),
                    references: [...(req.references ?? [])],
                    attachmentNames: [...(req.attachmentNames ?? [])],
                    reason: "external_recipient_requires_human_approval",
                    status: "pending",
                    editedByHuman: false,
                    createdMs: nowMs,
                    updatedMs: nowMs
                  }
                  yield* Ref.update(approvalsRef, (current) => {
                    const next = new Map(current)
                    next.set(approval.approvalId, approval)
                    return next
                  })
                  yield* Effect.logInfo("Queued outbound operator email for human approval").pipe(
                    Effect.annotateLogs({
                      teamId,
                      operatorId,
                      approvalId: approval.approvalId
                    })
                  )
                  return {
                    mode: "pending_approval",
                    message: null,
                    approval
                  } satisfies SendOutboundEmailResult
                }

                const delivery = yield* dispatchResendDelivery({
                  fromAddress: inbox.emailAddress,
                  fromDisplayName: inbox.displayName,
                  toAddresses: req.toAddresses,
                  ccAddresses: req.ccAddresses ?? [],
                  subject: req.subject.trim(),
                  textBody: req.textBody,
                  inReplyTo: req.inReplyTo,
                  references: req.references ?? []
                })

                const rfcMessageId = `<${randomUUID()}@${inboxDomain || config.defaultEmailDomain}>`
                const linkedSessionId = yield* resolveSessionForThread(
                  operatorId,
                  rfcMessageId,
                  req.inReplyTo,
                  req.references ?? []
                )

                const record: OperatorInboxMessageRecord = {
                  messageId: `oim_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
                  rfcMessageId,
                  operatorId,
                  teamId,
                  direction: "outbound",
                  fromAddress: inbox.emailAddress,
                  toAddresses: [...req.toAddresses],
                  ccAddresses: [...(req.ccAddresses ?? [])],
                  subject: req.subject.trim(),
                  textBody: req.textBody,
                  ...(req.inReplyTo ? { inReplyTo: req.inReplyTo } : {}),
                  references: [...(req.references ?? [])],
                  linkedSessionId,
                  spfResult: "pass",
                  dkimResult: "pass",
                  tainted: false,
                  deliveryMode: delivery.deliveryMode,
                  providerMessageId: delivery.providerMessageId,
                  createdMs: nowMs
                }

                yield* Ref.update(messagesRef, (items) => [...items, record])
                return {
                  mode: delivery.deliveryMode,
                  message: record,
                  approval: null
                } satisfies SendOutboundEmailResult
              })
            )
          }
        )

        const approveOutboundEmail = Effect.fn("OperatorInboxService.approveOutboundEmail")(
          function*(
            teamId: string,
            operatorId: string,
            approvalId: string,
            edits?: ApproveOperatorEmailRequest | undefined
          ) {
            const operator = yield* roles.getOperator(teamId, operatorId).pipe(
              Effect.mapError(
                (err) =>
                  new OperatorInboxError({
                    code: err.code === "not_found" ? "not_found" : "invalid_payload",
                    status: err.status,
                    message: err.message
                  })
              )
            )
            if (!operator.inbox || !operator.inbox.enabled) {
              return yield* Effect.fail(
                new OperatorInboxError({
                  code: "not_found",
                  status: 404,
                  message: `Operator ${operatorId} does not have an enabled email inbox.`
                })
              )
            }
            const inbox = operator.inbox
            const nowMs = yield* Clock.currentTimeMillis
            return yield* writeLock.withPermits(1)(
              Effect.gen(function*() {
                const all = yield* Ref.get(approvalsRef)
                const pending = all.get(approvalId)
                if (
                  !pending ||
                  pending.teamId !== teamId ||
                  pending.operatorId !== operatorId ||
                  pending.status !== "pending"
                ) {
                  return yield* Effect.fail(
                    new OperatorInboxError({
                      code: "not_found",
                      status: 404,
                      message: `Pending outbound approval ${approvalId} not found.`
                    })
                  )
                }

                const finalTo = edits?.toAddresses ?? pending.toAddresses
                const finalSubject = (edits?.subject ?? pending.subject).trim()
                const finalBody = edits?.textBody ?? pending.textBody
                const editedByHuman =
                  finalSubject !== pending.subject ||
                  finalBody !== pending.textBody ||
                  edits?.toAddresses !== undefined

                const delivery = yield* dispatchResendDelivery({
                  fromAddress: inbox.emailAddress,
                  fromDisplayName: inbox.displayName,
                  toAddresses: finalTo,
                  ccAddresses: pending.ccAddresses,
                  subject: finalSubject,
                  textBody: finalBody,
                  inReplyTo: pending.inReplyTo,
                  references: pending.references
                })

                const inboxDomain = extractDomain(inbox.emailAddress) || config.defaultEmailDomain
                const rfcMessageId = `<${randomUUID()}@${inboxDomain}>`
                const linkedSessionId = yield* resolveSessionForThread(
                  operatorId,
                  rfcMessageId,
                  pending.inReplyTo,
                  pending.references
                )

                const message: OperatorInboxMessageRecord = {
                  messageId: `oim_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
                  rfcMessageId,
                  operatorId,
                  teamId,
                  direction: "outbound",
                  fromAddress: inbox.emailAddress,
                  toAddresses: [...finalTo],
                  ccAddresses: [...pending.ccAddresses],
                  subject: finalSubject,
                  textBody: finalBody,
                  ...(pending.inReplyTo ? { inReplyTo: pending.inReplyTo } : {}),
                  references: [...pending.references],
                  linkedSessionId,
                  spfResult: "pass",
                  dkimResult: "pass",
                  tainted: false,
                  deliveryMode: delivery.deliveryMode,
                  providerMessageId: delivery.providerMessageId,
                  createdMs: nowMs
                }

                const updatedApproval: OperatorOutboundApprovalRecord = {
                  ...pending,
                  toAddresses: [...finalTo],
                  subject: finalSubject,
                  textBody: finalBody,
                  editedByHuman,
                  status: "approved_sent",
                  sentMessageId: message.messageId,
                  updatedMs: nowMs
                }

                yield* Ref.update(approvalsRef, (current) => {
                  const next = new Map(current)
                  next.set(approvalId, updatedApproval)
                  return next
                })
                yield* Ref.update(messagesRef, (items) => [...items, message])

                return { approval: updatedApproval, message }
              })
            )
          }
        )

        const rejectOutboundEmail = Effect.fn("OperatorInboxService.rejectOutboundEmail")(
          function*(teamId: string, operatorId: string, approvalId: string) {
            const nowMs = yield* Clock.currentTimeMillis
            return yield* writeLock.withPermits(1)(
              Effect.gen(function*() {
                const all = yield* Ref.get(approvalsRef)
                const pending = all.get(approvalId)
                if (
                  !pending ||
                  pending.teamId !== teamId ||
                  pending.operatorId !== operatorId ||
                  pending.status !== "pending"
                ) {
                  return yield* Effect.fail(
                    new OperatorInboxError({
                      code: "not_found",
                      status: 404,
                      message: `Pending outbound approval ${approvalId} not found.`
                    })
                  )
                }
                const updated: OperatorOutboundApprovalRecord = {
                  ...pending,
                  status: "rejected",
                  updatedMs: nowMs
                }
                yield* Ref.update(approvalsRef, (current) => {
                  const next = new Map(current)
                  next.set(approvalId, updated)
                  return next
                })
                return updated
              })
            )
          }
        )

        const listMessages = Effect.fn("OperatorInboxService.listMessages")(function*(
          teamId: string,
          operatorId: string
        ) {
          const all = yield* Ref.get(messagesRef)
          return all
            .filter((m) => m.teamId === teamId && m.operatorId === operatorId)
            .sort((a, b) => b.createdMs - a.createdMs)
        })

        const listPendingApprovals = Effect.fn("OperatorInboxService.listPendingApprovals")(
          function*(teamId: string, operatorId: string) {
            const all = yield* Ref.get(approvalsRef)
            return [...all.values()]
              .filter(
                (a) =>
                  a.teamId === teamId && a.operatorId === operatorId && a.status === "pending"
              )
              .sort((a, b) => b.createdMs - a.createdMs)
          }
        )

        return OperatorInboxService.of({
          ingestInboundWebhook,
          sendOrQueueOutboundEmail,
          approveOutboundEmail,
          rejectOutboundEmail,
          listMessages,
          listPendingApprovals
        })
      })
    )

  static readonly Live = OperatorInboxService.makeLayer()
}
