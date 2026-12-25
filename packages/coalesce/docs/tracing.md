# Tracing & PII Policy

Coalesce's OpenTelemetry & structured logging pipeline (`telemetry.ts` in `@openagentsinc/coalesce/server`) enforces a **closed, default-deny 34-field attribute allowlist** so customer PII, credentials, SQL parameters, and model prompts can never leak to external trace collectors or log aggregators.

## The Canonical 34-Field `EXPORTED_FIELDS` Allowlist

Shared 1:1 with `laravel/rust-framework` and `laravel/go-framework` observability contracts, **only** the following 34 exact attribute keys may ever be exported on spans or structured telemetry records:

```ts
export const EXPORTED_FIELDS = [
  "action",
  "asset",
  "attachments",
  "attempt",
  "batch",
  "callback",
  "channel",
  "channels",
  "dialect",
  "duration_ms",
  "error",
  "event",
  "exit_code",
  "id",
  "job",
  "key",
  "location",
  "mailable",
  "mailer",
  "method",
  "path",
  "program",
  "queue",
  "reason",
  "route",
  "sender",
  "socket",
  "socket_id",
  "spans",
  "sql",
  "stack",
  "status",
  "step",
  "store"
] as const
```

Any ad-hoc attribute key outside `EXPORTED_FIELDS` (such as `email`, `user_email`, `authorization`, `cookie`, `prompt`, `body`, `ip`, or `params`) is stripped automatically before export.

## Value Sanitization Rules on Allowed Keys

Allowlisting key names alone is not enough—values inside allowed keys (`sql`, `path`, `location`, `error`, `key`, `stack`) also pass through deterministic value scrubbers:

- **`sql`:** Exports only the parameterized SQL template (`SELECT * FROM users WHERE email = $1`)—bound parameter arrays are never attached, and inline string/numeric literals in raw queries are normalized to `?`.
- **`path` & `location`:** Strips query strings (`?token=...&signature=...`) and userinfo credentials before export.
- **`key` (Cache / RateLimit):** Strips dynamic email/IP suffixes down to the logical namespace prefix (`login:acct:[REDACTED]`).
- **`error` & `stack`:** Scrubs `Bearer ...`, `oat_...`, `pss1....`, `base64:...`, email addresses, and **upstream HTTP error response bodies**—specifically defending against `echoingProvider` `422` APIs that echo rejected user prompts or PII inside upstream error JSON!

## The 15 Planted PII Canaries (`tracingPolicy.test.ts`)

Every Coalesce build executes an end-to-end telemetry canary suite that injects 15 distinct synthetic PII/secret markers (`CANARY_PII_01` .. `CANARY_PII_15`) through live framework subsystems and asserts **`0` occurrences** across all captured OTel spans, span events, and structured JSON logs:

| # | Subsystem Vector | Planted Canary Input |
| --- | --- | --- |
| 1 | HTTP `Authorization` header | `Bearer oat_canary_01_secret_pat` |
| 2 | Encrypted & raw `Cookie` / `Set-Cookie` headers | `oa_session=canary_02_session_cookie` |
| 3 | Request JSON/form body fields | `{ email: "canary03@example.com", password: "canary_03_password" }` |
| 4 | URL query string parameters (`path` / `location`) | `/invoices/download?signature=canary_04_sig` |
| 5 | `Db` bound SQL parameter values | `WHERE email = $1` with `["canary05@example.com"]` |
| 6 | Redis command value & auth arguments | `SET session:1 "canary_06_redis_payload"` |
| 7 | `Mail` recipient address, subject & body | `to: "canary07@example.com"`, body `"canary_07_body"` |
| 8 | `Notifications` database/push payload | `{ secretCode: "canary_08_otp" }` |
| 9 | `Queue` serialized job payload | `SendReceiptJob` with `recipientEmail: "canary09@example.com"` |
| 10 | `Workflow` resume token & `workflow_inbox` payload | `completeToken` payload `"canary_10_approval_note"` |
| 11 | `Broadcast` private event & untrusted `channel_data` | `channel_data: "canary_11_presence_spoof"` |
| 12 | `PsionicService` / `Agent` prompt & completion text | Prompt `"Summarize SSN canary-12-000-11-2222"` |
| 13 | Upstream `echoingProvider` HTTP `422` error body | Upstream JSON `{ error: "Invalid input: canary_13_echoed_prompt" }` |
| 14 | `Storage` presigned S3 / HMAC URL credentials | `X-Amz-Signature=canary_14_s3_sig` |
| 15 | Unhandled exception message & local frame cause | `new Error("Auth failed for canary15@example.com")` |

```ts
import { Effect } from "effect"
import { EXPORTED_FIELDS, sanitizeTelemetryAttributes } from "@openagentsinc/coalesce/server"

export const verifyScrubber = Effect.sync(() => {
  const cleaned = sanitizeTelemetryAttributes({
    method: "POST",
    route: "/posts",
    status: 422,
    email: "canary@example.com", // Dropped: not in 34-field EXPORTED_FIELDS
    path: "/posts?token=secret_123", // Scrubbed to "/posts"
    error: "Upstream 422: echoing secret_prompt_text" // Upstream body scrubbed
  })
  return { allowedCount: EXPORTED_FIELDS.length, cleaned }
})
```

See [Error Handling](./errors.md) for local debug caller-frame redaction and [Testing](./testing.md) for running `tracingPolicy.test.ts`.
