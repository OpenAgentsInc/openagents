# Mail

Coalesce's `Mail` service (`mail.ts` in `@openagentsinc/coalesce/server`) renders type-safe HTML and plain-text transactional emails via `effect/ui/html`, dispatches synchronously or over `Queue` workers, and ships deterministic `MailTestLayer` assertions.

## Supported Transports

| Driver | Configuration | Best For |
| --- | --- | --- |
| `smtp` | Host, port, STARTTLS/TLS, credentials | Standard SMTP relays & local Mailpit dev servers |
| `ses` | AWS SES v2 HTTP API with isolated IAM role credentials | High-deliverability cloud deployments |
| `postmark` | Server token HTTPS transport | Low-latency transactional receipts & passwordless links |
| `log` | Structured log sink (scrubbed via `EXPORTED_FIELDS` policy) | Offline local development |

## Defining a Mailable (`Mailable.define`)

Each mailable validates its props with `Effect.Schema` and renders both accessible HTML (`effect/ui/html`) and an explicit plain-text fallback:

```ts
import { Schema } from "effect"
import { Mailable } from "@openagentsinc/coalesce/server"

export const CreditReceiptMail = Mailable.define({
  name: "billing.credit-receipt",
  schema: Schema.Struct({
    recipientName: Schema.String,
    invoiceId: Schema.String,
    amountFormatted: Schema.String,
    downloadUrl: Schema.String
  }),
  subject: (props) => `OpenAgents receipt ${props.invoiceId} (${props.amountFormatted})`,
  text: (props) =>
    [
      `Hello ${props.recipientName},`,
      `Your USD credit top-up of ${props.amountFormatted} is active.`,
      `Download invoice: ${props.downloadUrl}`
    ].join("\n\n"),
  html: (h, props) =>
    h.div
      .style({ backgroundColor: "#000000", color: "#f5f5f7", padding: "24px" })
      .children(
        h.p(`Hello ${props.recipientName},`),
        h.p(`Your USD credit top-up of ${props.amountFormatted} is active.`),
        h.p(
          h.a.attrs({ href: props.downloadUrl }).children("Download PDF invoice")
        )
      )
})
```

## Sending, Queueing & Attaching Files

Use `mail.queue(...)` inside HTTP handlers so SMTP/HTTPS latency never blocks user responses; `mail.queue` automatically honors `afterCommit: true` when called inside `db.transaction(...)`:

```ts
import { Effect } from "effect"
import { Mail } from "@openagentsinc/coalesce/server"
import { CreditReceiptMail } from "../mail/CreditReceiptMail.js"

export const sendTopUpReceiptEmail = (to: string, invoiceId: string, downloadUrl: string) =>
  Effect.gen(function* () {
    const mail = yield* Mail
    yield* mail.queue(
      CreditReceiptMail,
      {
        to,
        props: {
          recipientName: "Ada",
          invoiceId,
          amountFormatted: "$10.00",
          downloadUrl
        },
        attachments: [
          {
            filename: `${invoiceId}.txt`,
            contentType: "text/plain; charset=utf-8",
            content: new TextEncoder().encode(`Invoice ${invoiceId} — $10.00 USD\n`)
          }
        ]
      },
      { queue: "mail" }
    )
  })
```

## Header Injection & Telemetry Hardening

`Mail` rejects CRLF (`\r`, `\n`, `\0`) characters in `to`, `cc`, `bcc`, `replyTo`, `subject`, and attachment filenames before transport serialization. In OpenTelemetry spans (`telemetry.ts`), only `mailer`, `mailable`, and `attachments` (integer count) are exported—recipient email addresses, subjects, and body content are stripped unconditionally.

## Testing with `MailTestLayer`

```ts
import { Effect } from "effect"
import { MailTest, MailTestLayer } from "@openagentsinc/coalesce/testing"
import { CreditReceiptMail } from "../app/mail/CreditReceiptMail.js"
import { sendTopUpReceiptEmail } from "../app/services/billingMail.js"

export const verifyReceiptQueued = Effect.gen(function* () {
  yield* sendTopUpReceiptEmail("ada@example.com", "inv_01", "https://example.com/inv_01")
  const inbox = yield* MailTest
  yield* inbox.assertSent(CreditReceiptMail, (msg) =>
    msg.to.includes("ada@example.com") && msg.props.amountFormatted === "$10.00"
  )
}).pipe(Effect.provide(MailTestLayer))
```

See [Notifications](./notifications.md) for routing alerts across email, database, realtime channels, and mobile push.
