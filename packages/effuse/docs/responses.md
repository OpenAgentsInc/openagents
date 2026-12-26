# Responses

`EffuseResponse` (`Response` in `@openagentsinc/effuse/server`) provides immutable, Effect-composable builders for JSON payloads, `EffusePage` SSR HTML, Server-Sent Events (`SSE`), safe redirects, encrypted cookies, and `O_NOFOLLOW`-confined static files.

## JSON, Status Codes & Empty Responses

```ts
import { Effect } from "effect"
import { EffuseResponse, type RequestContext } from "@openagentsinc/effuse/server"

export const createTopUpReceipt = (_ctx: RequestContext) =>
  Effect.succeed(
    EffuseResponse.json(
      {
        receiptId: "rcpt_01JFX9",
        amountFormatted: "$10.00",
        currency: "USD"
      },
      {
        status: 201,
        headers: { "Cache-Control": "no-store" }
      }
    )
  )

export const acknowledgeWebhook = (_ctx: RequestContext) =>
  Effect.succeed(EffuseResponse.noContent()) // 204 No Content
```

## `EffusePage` HTML SSR & Visit Envelopes

Calling `PageDef.render(ctx, props)` negotiates automatically based on request headers:
- **Initial Browser Request:** Emits `200 OK` `text/html; charset=utf-8` starting with `<!doctype html>`, `<html lang="en" data-theme="dark">`, `"Psionic Sans"` and `"Psionic Mono"` typography variables, hashed Vite CSS/JS bundles, rendered `effect/ui/html` markup, and `<script id="__EFFUSE_PAGE__" type="application/json">` with `</script>` sequences escaped (`\u003c/script>`).
- **`X-Effuse: true` Client Visit:** Emits `200 OK` `application/json` with `X-Effuse: true` and `Vary: X-Effuse` containing `{ component, props, url, version }`.

## Safe Redirects & Cross-Origin `Referer` Stripping (`EffuseResponse.back`)

Open-redirect vulnerabilities frequently arise when `back()` blindly echoes an attacker-controlled `Referer` header. Effuse's `EffuseResponse.back(fallback, ctx)` parses `Referer` strictly and **strips any cross-origin, protocol-relative (`//evil.example`), or non-HTTP(S) `Referer`**, falling back to the verified application origin + `fallback` path (default `"/"`).

For `POST` / `PUT` / `PATCH` / `DELETE` mutations during `X-Effuse: true` visits, `EffuseResponse.redirect` automatically normalizes `302` to `303 See Other` so browsers follow the redirect with `GET`.

```ts
import { Effect } from "effect"
import { EffuseResponse, type RequestContext } from "@openagentsinc/effuse/server"

export const handlePreferencesSaved = (_ctx: RequestContext) =>
  Effect.succeed(
    EffuseResponse.back("/settings", {
      flash: { notice: "Preferences updated." }
    })
  )
```

## Streaming Server-Sent Events (`EffuseResponse.sse`)

Stream Effect `Stream.Stream` chunks directly over HTTP/1.1 or HTTP/2 with automatic client-disconnect fiber interruption and heartbeat comments:

```ts
import { Duration, Schedule, Stream } from "effect"
import { EffuseResponse, type RequestContext } from "@openagentsinc/effuse/server"

export const streamRunProgress = (_ctx: RequestContext) => {
  const events = Stream.fromSchedule(Schedule.spaced(Duration.seconds(1))).pipe(
    Stream.take(5),
    Stream.map((tick) => ({
      event: "progress",
      id: String(tick),
      data: { step: tick + 1, total: 5 }
    }))
  )
  return EffuseResponse.sse(events, { keepAliveMs: 15_000 })
}
```

## Static Assets & Downloads (`openInRoot` / `O_NOFOLLOW`)

Both `public/` static asset serving and `EffuseResponse.download(rootDir, relativePath)` resolve files through Effuse's `openInRoot` descriptor confinement (`O_NOFOLLOW` + lexical dot-segment rejection). Symlinks pointing outside `public/` or storage roots fail immediately with `404 Not Found`—eliminating path traversal and symlink-race disclosures.

## Setting Encrypted Cookies

```ts
import { Effect } from "effect"
import { EffuseResponse, type RequestContext } from "@openagentsinc/effuse/server"

export const rememberWorkspace = (_ctx: RequestContext, workspaceSlug: string) =>
  Effect.succeed(
    EffuseResponse.json({ ok: true }).withCookie("effuse_workspace", workspaceSlug, {
      maxAgeSec: 30 * 86_400,
      httpOnly: true,
      sameSite: "lax",
      secure: true
    })
  )
```

See [Resource Handlers & `EffusePage`](./handlers.md) and [File Storage](./storage.md) for companion details.
