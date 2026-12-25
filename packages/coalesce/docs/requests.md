# Requests

`CoalesceRequest` (`ctx.request` in `@openagentsinc/coalesce/server`) provides immutable, typed access to HTTP method, URL, route parameters, query strings, headers, decrypted cookies, client IP, and memory-bounded JSON/form/multipart payloads.

## Memory-Amplification & Slowloris Protections

Untrusted request parsers are a classic denial-of-service vector via deeply nested brackets (`a[b][c]...`), hash-collision key floods, or stalled chunked uploads. `HttpKernel` enforces four non-bypassable structural bounds before body data reaches validation or handlers:

| Limit | Default | Rejection Status & Error Code |
| --- | --- | --- |
| Body receive deadline (`SERVER_BODY_TIMEOUT`) | `60,000` ms (`60` s) | `408 Request Timeout` (`body_timeout`) |
| Max JSON / URL-encoded body size | `2` MiB (`2_097_152` B) | `413 Payload Too Large` (`payload_too_large`) |
| Max container nesting depth | `<= 32` levels | `400 Bad Request` (`nesting_depth_exceeded`) |
| Max total object / form keys | `<= 1,000` keys | `400 Bad Request` (`key_count_exceeded`) |

Multipart upload endpoints can raise byte limits explicitly per route (`maxBodyBytes`) while retaining key-count and nesting-depth caps on metadata fields.

## Inspecting Headers, Query, Cookies & Client IP

```ts
import { Effect, Option } from "effect"
import type { RequestContext } from "@openagentsinc/coalesce/server"

export const inspectIncomingRequest = (ctx: RequestContext) =>
  Effect.sync(() => {
    const req = ctx.request

    // Case-insensitive header lookup
    const requestId = req.header("x-request-id") ?? crypto.randomUUID()

    // Trusted client IP (honors X-Forwarded-For ONLY when peer matches TRUSTED_PROXIES)
    const clientIp = req.ip()

    // Decrypted AES-256-GCM cookie lookup -> Option<string>
    const themePref: Option.Option<string> = req.cookie("oa_theme")

    // Negotiation helpers
    const isJson = req.expectsJson()
    const isCoalesce = req.isCoalesceVisit() // X-Coalesce: true
    const isPrecog = req.isPrecognitive() // Precognition: true

    return {
      requestId,
      clientIp,
      theme: Option.getOrElse(themePref, () => "psionic"),
      isJson,
      isCoalesce,
      isPrecog
    }
  })
```

## Validated Input Access

Never cast `ctx.body` with `as MyType`. Pair `ctx.body` or `ctx.query` with `validateInput(schema, payload)` from `@openagentsinc/coalesce/server` so malformed types, extra whitespace, or out-of-range numbers produce structured `422 Unprocessable Content` field errors automatically:

```ts
import { Effect, Schema } from "effect"
import { validateInput, type RequestContext } from "@openagentsinc/coalesce/server"

export const ListInvoicesQuery = Schema.Struct({
  status: Schema.optional(Schema.Literals(["paid", "open", "void"])),
  limit: Schema.optional(Schema.NumberFromString.pipe(Schema.int(), Schema.between(1, 100)))
})

export const listInvoices = (ctx: RequestContext) =>
  Effect.gen(function* () {
    const query = yield* validateInput(ListInvoicesQuery, ctx.query)
    const limit = query.limit ?? 25
    return yield* ctx.json({
      items: [],
      limit,
      currency: "USD"
    })
  })
```

## Multipart File Uploads

Uploaded files are streamed into bounded temporary descriptors (`UploadedFile`) carrying verified byte length, SHA-256 digest, client filename (stripped of path separators and control bytes), and magic-byte MIME sniffing—never trusting client-supplied `Content-Type` headers alone:

```ts
import { Effect } from "effect"
import { Storage, type RequestContext } from "@openagentsinc/coalesce/server"

export const storeAvatar = (ctx: RequestContext) =>
  Effect.gen(function* () {
    const file = yield* ctx.request.file("avatar", {
      maxBytes: 5 * 1024 * 1024,
      allowedMimeTypes: ["image/png", "image/webp", "image/jpeg"]
    })
    const storage = yield* Storage
    const storedPath = yield* storage.putFile("avatars", file)
    return yield* ctx.json({ path: storedPath }, { status: 201 })
  })
```

See [Isomorphic Validation & Precognition](./validation.md) for schema rules and [File Storage](./storage.md) for `openInRoot` / `O_NOFOLLOW` disk confinement.
