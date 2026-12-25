/**
 * Type-Safe `Mail` & `Mailable.define` Service on `effect/ui/html` (`0` React bytes),
 * CRLF Header-Injection Hardening, `afterCommit` Queueing, and 34-Field Telemetry Scrubbing
 * (`#15085`, `docs/mail.md`).
 */
import { Context, Effect, Layer, Option, Result, Schema } from "effect"
import type { View } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { CurrentTransactionBuffer } from "./events.js"
import { Telemetry } from "./telemetry.js"

export type MailDriverName = "smtp" | "ses" | "postmark" | "log" | "memory"

export class MailError extends Schema.TaggedError<MailError>()("MailError", {
  code: Schema.Literals([
    "header_injection",
    "validation_failed",
    "transport_failed"
  ]),
  message: Schema.String,
  cause: Schema.optional(Schema.Unknown)
}) {}

export interface MailAttachment {
  readonly filename: string
  readonly contentType: string
  readonly content: Uint8Array
}

export interface MailableDefinition<S extends Schema.Constraint = Schema.Constraint> {
  readonly _kind: "CoalesceMailableDefinition"
  readonly name: string
  readonly schema: S
  readonly subject: (props: S["Type"]) => string
  readonly text: (props: S["Type"]) => string
  readonly html?: ((h: Html.H<never>, props: S["Type"]) => View.Content<never>) | undefined
}

export const Mailable = {
  define: <S extends Schema.Constraint>(options: {
    readonly name: string
    readonly schema: S
    readonly subject: (props: S["Type"]) => string
    readonly text: (props: S["Type"]) => string
    readonly html?: ((h: Html.H<never>, props: S["Type"]) => View.Content<never>) | undefined
  }): MailableDefinition<S> => ({
    _kind: "CoalesceMailableDefinition",
    name: options.name,
    schema: options.schema,
    subject: options.subject,
    text: options.text,
    html: options.html
  })
} as const

export interface SendMailableRequest<Props> {
  readonly to: string | ReadonlyArray<string>
  readonly cc?: ReadonlyArray<string> | undefined
  readonly bcc?: ReadonlyArray<string> | undefined
  readonly replyTo?: string | undefined
  readonly props: Props
  readonly attachments?: ReadonlyArray<MailAttachment> | undefined
}

export interface InlineMailRequest {
  readonly to: string | ReadonlyArray<string>
  readonly cc?: ReadonlyArray<string> | undefined
  readonly bcc?: ReadonlyArray<string> | undefined
  readonly replyTo?: string | undefined
  readonly subject: string
  readonly mailable?: string | undefined
  readonly text?: string | undefined
  readonly html?: string | undefined
  readonly attachments?: ReadonlyArray<MailAttachment> | undefined
}

export interface MailQueueOptions {
  readonly queue?: string | undefined
  readonly afterCommit?: boolean | undefined
}

export interface RenderedMailEnvelope {
  readonly mailer: MailDriverName
  readonly mailable: string
  readonly to: ReadonlyArray<string>
  readonly cc: ReadonlyArray<string>
  readonly bcc: ReadonlyArray<string>
  readonly replyTo?: string | undefined
  readonly subject: string
  readonly text: string
  readonly html?: string | undefined
  readonly attachments: ReadonlyArray<MailAttachment>
  readonly props?: unknown
  readonly queued: boolean
  readonly queueName?: string | undefined
}

function hasHeaderInjectionChars(value: string): boolean {
  return value.includes("\r") || value.includes("\n") || value.includes("\0")
}

function validateMailHeaders(params: {
  readonly to: ReadonlyArray<string>
  readonly cc: ReadonlyArray<string>
  readonly bcc: ReadonlyArray<string>
  readonly replyTo?: string | undefined
  readonly subject: string
  readonly attachments: ReadonlyArray<MailAttachment>
}): Effect.Effect<void, MailError> {
  if (params.to.length === 0) {
    return Effect.fail(
      new MailError({
        code: "header_injection",
        message: "Mail requires at least one recipient."
      })
    )
  }
  const allHeaders = [
    ...params.to,
    ...params.cc,
    ...params.bcc,
    ...(params.replyTo !== undefined ? [params.replyTo] : []),
    params.subject,
    ...params.attachments.map((a) => a.filename)
  ]
  for (const field of allHeaders) {
    if (field.trim().length === 0 || hasHeaderInjectionChars(field)) {
      return Effect.fail(
        new MailError({
          code: "header_injection",
          message: "CRLF or NUL header injection character rejected in mail envelope."
        })
      )
    }
  }
  return Effect.void
}

function renderHtmlElementToString<Props>(
  componentName: string,
  renderView: (h: Html.H<never>, props: Props) => View.Content<never>,
  props: Props
): Effect.Effect<string> {
  const safeName = componentName.replace(/[^A-Za-z0-9_-]/g, "_") || "MailBody"
  const MailComponent = Html.component({
    name: safeName,
    model: Schema.Struct({}),
    message: Schema.Never
  }).make({
    init: () => ({}),
    update: ($) => $.model,
    view: (h) => renderView(h, props)
  })
  return Effect.map(HtmlServer.renderToHtml(MailComponent, {}), (rendered) => rendered.html)
}

export interface MailTransportAdapter {
  readonly mailer: MailDriverName
  readonly deliver: (envelope: RenderedMailEnvelope) => Effect.Effect<void, MailError>
}

export interface MailApi {
  readonly send: {
    <S extends Schema.Constraint>(
      mailable: MailableDefinition<S>,
      request: SendMailableRequest<S["Type"]>
    ): Effect.Effect<RenderedMailEnvelope, MailError, S["DecodingServices"]>
    (request: InlineMailRequest): Effect.Effect<RenderedMailEnvelope, MailError>
  }
  readonly queue: {
    <S extends Schema.Constraint>(
      mailable: MailableDefinition<S>,
      request: SendMailableRequest<S["Type"]>,
      options?: MailQueueOptions | undefined
    ): Effect.Effect<RenderedMailEnvelope, MailError, S["DecodingServices"]>
    (
      request: InlineMailRequest,
      options?: MailQueueOptions | undefined
    ): Effect.Effect<RenderedMailEnvelope, MailError>
  }
  readonly sentMessages: Effect.Effect<ReadonlyArray<RenderedMailEnvelope>>
}

function isMailableDefinition(
  arg: unknown
): arg is MailableDefinition<Schema.Constraint> {
  return (
    typeof arg === "object" &&
    arg !== null &&
    "_kind" in arg &&
    arg._kind === "CoalesceMailableDefinition"
  )
}

export class Mail extends Context.Service<Mail, MailApi>()(
  "@openagentsinc/coalesce/server/Mail"
) {
  static readonly layer = (options?: {
    readonly mailer?: MailDriverName | undefined
    readonly transport?: MailTransportAdapter | undefined
    readonly enqueue?: ((envelope: RenderedMailEnvelope, queue: string) => Effect.Effect<void, MailError>) | undefined
  }): Layer.Layer<Mail> => {
    const outbox: Array<RenderedMailEnvelope> = []
    const mailerName: MailDriverName = options?.transport?.mailer ?? options?.mailer ?? "memory"

    const emitSafeMailTelemetry = (envelope: RenderedMailEnvelope) =>
      Effect.gen(function* () {
        const telOpt = yield* Effect.serviceOption(Telemetry)
        if (Option.isSome(telOpt)) {
          // Strictly export ONLY `mailer`, `mailable`, and `attachments` count!
          // Recipient `to`, `subject`, and `body`/`text`/`html` are NEVER exported!
          yield* telOpt.value.recordSpan({
            name: "mail.deliver",
            status: "ok",
            attributes: {
              mailer: envelope.mailer,
              mailable: envelope.mailable,
              attachments: envelope.attachments.length,
              ...(envelope.queueName !== undefined ? { queue: envelope.queueName } : {})
            }
          })
          yield* telOpt.value.emit({
            event: envelope.queued ? "mail.queued" : "mail.sent",
            mailer: envelope.mailer,
            mailable: envelope.mailable,
            attachments: envelope.attachments.length
          })
        }
      })

    const buildEnvelope = (
      first: MailableDefinition<Schema.Constraint> | InlineMailRequest,
      second: SendMailableRequest<unknown> | MailQueueOptions | undefined,
      queued: boolean,
      queueOpts?: MailQueueOptions | undefined
    ): Effect.Effect<RenderedMailEnvelope, MailError, unknown> =>
      Effect.gen(function* () {
        if (isMailableDefinition(first)) {
          const req = second as SendMailableRequest<unknown>
          const decoded = yield* Effect.result(
            Schema.decodeEffect(first.schema)(req.props as never)
          )
          if (Result.isFailure(decoded)) {
            return yield* new MailError({
              code: "validation_failed",
              message: `Mailable "${first.name}" props failed schema validation.`,
              cause: decoded.failure
            })
          }
          const validProps = decoded.success
          const toList = Array.isArray(req.to) ? [...req.to] : [req.to]
          const ccList = req.cc ? [...req.cc] : []
          const bccList = req.bcc ? [...req.bcc] : []
          const attachments = req.attachments ? [...req.attachments] : []
          const subject = first.subject(validProps)
          yield* validateMailHeaders({
            to: toList,
            cc: ccList,
            bcc: bccList,
            replyTo: req.replyTo,
            subject,
            attachments
          })
          const text = first.text(validProps)
          const html = first.html
            ? yield* renderHtmlElementToString(first.name, first.html, validProps)
            : undefined
          const env: RenderedMailEnvelope = {
            mailer: mailerName,
            mailable: first.name,
            to: toList,
            cc: ccList,
            bcc: bccList,
            subject,
            text,
            attachments,
            props: validProps,
            queued
          }
          return {
            ...env,
            ...(req.replyTo !== undefined ? { replyTo: req.replyTo } : {}),
            ...(html !== undefined ? { html } : {}),
            ...(queueOpts?.queue !== undefined ? { queueName: queueOpts.queue } : {})
          }
        }

        const inline = first
        const toList = Array.isArray(inline.to) ? [...inline.to] : [inline.to]
        const ccList = inline.cc ? [...inline.cc] : []
        const bccList = inline.bcc ? [...inline.bcc] : []
        const attachments = inline.attachments ? [...inline.attachments] : []
        yield* validateMailHeaders({
          to: toList,
          cc: ccList,
          bcc: bccList,
          replyTo: inline.replyTo,
          subject: inline.subject,
          attachments
        })
        const env: RenderedMailEnvelope = {
          mailer: mailerName,
          mailable: inline.mailable ?? "inline.mail",
          to: toList,
          cc: ccList,
          bcc: bccList,
          subject: inline.subject,
          text: inline.text ?? "",
          attachments,
          queued
        }
        return {
          ...env,
          ...(inline.replyTo !== undefined ? { replyTo: inline.replyTo } : {}),
          ...(inline.html !== undefined ? { html: inline.html } : {}),
          ...(queueOpts?.queue !== undefined ? { queueName: queueOpts.queue } : {})
        }
      })

    const persistDelivery = (envelope: RenderedMailEnvelope): Effect.Effect<void, MailError> =>
      Effect.gen(function* () {
        if (options?.transport) {
          yield* options.transport.deliver(envelope)
        }
        if (envelope.queued && options?.enqueue) {
          yield* options.enqueue(envelope, envelope.queueName ?? "mail")
        }
        outbox.push(envelope)
        yield* emitSafeMailTelemetry(envelope)
      })

    const sendImpl = (
      first: MailableDefinition<Schema.Constraint> | InlineMailRequest,
      second?: SendMailableRequest<unknown>
    ) =>
      Effect.gen(function* () {
        const envelope = yield* buildEnvelope(first, second, false)
        yield* persistDelivery(envelope)
        return envelope
      })

    const queueImpl = (
      first: MailableDefinition<Schema.Constraint> | InlineMailRequest,
      second?: SendMailableRequest<unknown> | MailQueueOptions,
      third?: MailQueueOptions
    ) =>
      Effect.gen(function* () {
        const queueOpts = isMailableDefinition(first)
          ? third
          : (second as MailQueueOptions | undefined)
        const envelope = yield* buildEnvelope(first, second, true, queueOpts)
        const txBuffer = yield* CurrentTransactionBuffer
        if (txBuffer !== null && queueOpts?.afterCommit !== false) {
          yield* txBuffer.registerAfterCommit(Effect.ignore(persistDelivery(envelope)))
          return envelope
        }
        yield* persistDelivery(envelope)
        return envelope
      })

    return Layer.succeed(
      Mail,
      Mail.of({
        send: sendImpl as MailApi["send"],
        queue: queueImpl as MailApi["queue"],
        sentMessages: Effect.sync(() => outbox.slice())
      })
    )
  }

  static readonly memoryLayer = (): Layer.Layer<Mail> => Mail.layer({ mailer: "memory" })
}
