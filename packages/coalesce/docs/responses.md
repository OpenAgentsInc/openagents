# Responses

`CoalesceResponse` (`@openagentsinc/coalesce/server`) provides immutable, Effect-composable builders for JSON payloads, `CoalescePage` SSR HTML, Server-Sent Events (`SSE`), safe redirects, encrypted cookies, and `O_NOFOLLOW`-confined static files.

## JSON, Status Codes & Empty Responses

```ts
import { Effect } from "effect"
import type { RequestContext } from "@openagentsinc/coalesce/server"

export const createTopUpReceipt = (ctx: RequestContext) =>
  Effect.succeed(
    ctx
      .response()
      .status(201)
      .header("Cache-Control", "no-store")
      .json({
        receiptId: "rcpt_01JFX9",
        amountFormatted: "$10.00",
        currency: "USD"
      })
  )

export const acknowledgeWebhook = (ctx: RequestContext) =>
  ctx.noContent() // 204 No Content
```

## `CoalescePage` HTML SSR & Visit Envelopes

Calling `ctx.page(PageDef, props)` negotiates automatically based on request headers:
- **Initial Browser Request:** Emits `200 OK` `text/html; charset=utf-8` starting with `<!doctype html>`, `<html lang="en" data-color-theme="psionic">` (or the configured `themes.defaultTheme`), `Psionic Sans` and `Psionic Mono` font preloads, hashed Vite Plus CSS/JS bundles, rendered `@openagentsinc/ui` markup, and `<script id="__COALESCE_PAGE__" type="application/json">` with `</script>` sequences escaped (`\u003c/script>`).
- **`X-Coalesce: true` Client Visit:** Emits `200 OK` `application/json` with `X-Coalesce: true` and `Vary: X-Coalesce` containing `{ component, props, url, version }`.

## Safe Redirects & Cross-Origin `Referer` Stripping (`ctx.back`)

Open-redirect vulnerabilities frequently arise when `back()` blindly echoes an attacker-controlled `Referer` header. Coalesce's `ctx.back({ fallback })` parses `Referer` strictly and **strips any cross-origin, protocol-relative (`//evil.example`), or non-HTTP(S) `Referer`**, falling back to the verified application origin + `fallback` path (default `"/"`).

For `POST` / `PUT` / `PATCH` / `DELETE` mutations during `X-Coalesce: true` visits, `ctx.redirect` automatically normalizes `302` to `303 See Other` so browsers follow the redirect with `GET`.

```ts
import type { RequestContext } from "@openagentsinc/coalesce/server"

export const handlePreferencesSaved = (ctx: RequestContext) =>
  ctx.back({
    fallback: "/settings",
    flash: { notice: "Preferences updated." }
  })
```

## Streaming Server-Sent Events (`ctx.sse`)

Stream Effect `Stream.Stream` chunks directly over HTTP/1.1 or HTTP/2 with automatic client-disconnect fiber interruption and heartbeat comments:

```ts
import { Duration, Schedule, Stream } from "effect"
import type { RequestContext } from "@openagentsinc/coalesce/server"

export const streamRunProgress = (ctx: RequestContext) => {
  const events = Stream.fromSchedule(Schedule.spaced(Duration.seconds(1))).pipe(
    Stream.take(5),
    Stream.map((tick) => ({
      event: "progress",
      id: String(tick),
      data: { step: tick + 1, total: 5 }
    }))
  )
  return ctx.sse(events, { keepAliveMs: 15_000 })
}
```

## Static Assets & Downloads (`openInRoot` / `O_NOFOLLOW`)

Both `public/` static asset serving and `ctx.download(rootDir, relativePath)` resolve files through Coalesce's `openInRoot` descriptor confinement (`O_NOFOLLOW` + lexical dot-segment rejection). Symlinks pointing outside `public/` or storage roots fail immediately with `404 Not Found`—eliminating traversal and symlink-race disclosures.

## Setting Encrypted Cookies

```ts
import { Effect } from "effect"
import type { RequestContext } from "@openagentsinc/coalesce/server"

export const rememberWorkspace = (ctx: RequestContext, workspaceSlug: string) =>
  Effect.succeed(
    ctx
      .response()
      .cookie("oa_workspace", workspaceSlug, {
        maxAgeSec: 30 * 86_400,
        httpOnly: true,
        sameSite: "lax",
        secure: true
      })
      .json({ ok: true })
  )
```

See [Resource Handlers & `CoalescePage`](./handlers.md) and [File Storage](./storage.md) for companion details.
