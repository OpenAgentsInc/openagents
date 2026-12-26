# Error Handling

Effuse leverages Effect's typed error channel (`Effect.Effect<EffuseResponse, E, R>`) and `Schema.TaggedError` so expected domain failures map deterministically to HTTP statuses without `try/catch` boilerplate, while unexpected defects are scrubbed before leaving the process.

## Canonical `Schema.TaggedError` HTTP Mapping

| Tagged Error Class | Default HTTP Status | Wire Response Behavior |
| --- | --- | --- |
| `ValidationError` | `422 Unprocessable Content` | Returns `{ message, errors }` on API/Precognition or flashes validation errors back to `EffusePage`. |
| `AuthenticationError` | `401 Unauthorized` | Redirects browser `web` visits to `/login` (`"Log in"`) or returns `{ message: "Unauthenticated." }` on API routes. |
| `AuthorizationError` | `403 Forbidden` | Emitted by `Policy.authorize`; returns `{ message }` without revealing model existence when scoped. |
| `ModelNotFoundError` | `404 Not Found` | Emitted by `findOrFail()`, `firstOrFail()`, and scoped route-model binding; never leaks table or primary-key SQL fragments in production. |
| `RateLimitExceededError` | `429 Too Many Requests` | Includes `Retry-After`, `X-RateLimit-Limit`, and `X-RateLimit-Remaining` headers. |
| `EffuseBootValidationError` | Startup Exit (`1`) | Aggregates every `BootValidationIssue` before binding ports. |

## Defining Custom Domain Errors (`ErrorHandler.define`)

Annotate application `Schema.TaggedError` types or register custom status mappers in `ErrorHandler.define`:

```ts
import { Effect, Schema } from "effect"
import { EffuseResponse, ErrorHandler, type RequestContext } from "@openagentsinc/effuse/server"

export class InsufficientCreditsError extends Schema.TaggedError<InsufficientCreditsError>()(
  "InsufficientCreditsError",
  {
    requiredUsdCents: Schema.Number,
    availableUsdCents: Schema.Number
  }
) {}

export const appErrorHandler = ErrorHandler.define({
  render: (error, _ctx: RequestContext) => {
    if (error instanceof InsufficientCreditsError) {
      const required = `$${(error.requiredUsdCents / 100).toFixed(2)}`
      return Effect.succeed(
        EffuseResponse.json(
          {
            code: "insufficient_credits",
            message: `At least ${required} in USD credits is required.`
          },
          { status: 402 }
        )
      )
    }
    return Effect.succeed(undefined) // Delegate to built-in Effuse mapper
  }
})
```

## Production Envelopes vs. Local Debug Renderer

### Production (`APP_ENV === "production"` or `"staging"`)
Unhandled defects (`500 Internal Server Error`) return an opaque `{ message: "Server error.", requestId }` JSON payload or a minimal dark-ground `500` HTML page. Stack traces, SQL queries, environment variables, upstream response bodies, and file paths are **never** serialized to external clients.

### Local Development (`APP_ENV === "development"`)
When an unhandled error occurs during local development on a browser request, Effuse renders a self-contained HTML debug inspector (`#000000` ground, `"Psionic Sans"` chrome, `"Psionic Mono"` stack frames, zero external CDN requests):

- Highlights the first application stack frame in `src/` or `bootstrap/` while collapsing internal `node_modules` frames.
- Displays the matched route, middleware chain, and Effect fiber trace.

## Caller-Frame & Secret Redaction

Even in local development debug pages and local error logs, Effuse passes stack frame locals, request headers, and error causes through deterministic caller-frame redaction:

- Strips `Authorization`, `Cookie`, `Set-Cookie`, `X-CSRF-Token`, `OPENAGENTS_API_KEY`, and `APP_KEY` values (`"[REDACTED]"`).
- Scrubs bound SQL parameter arrays, Redis command arguments, and `echoingProvider` upstream HTTP error bodies so pasted secrets or customer PII never appear in rendered frames or bug reports.

See [Tracing & PII Policy](./tracing.md) for the 34-field OpenTelemetry export allowlist and [Testing](./testing.md) for asserting error responses in Vitest.
