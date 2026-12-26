# Resource Handlers & `EffusePage` SSR

Effuse handlers are pure Effect functions (`(ctx: RequestContext) => Effect.Effect<EffuseResponse, E, R>`) organized around RESTful resources (`index`, `create`, `store`, `show`, `edit`, `update`, `destroy`).

## Resource-Oriented Design: Sub-Resources Over Custom Verbs

Keep handlers small and uniform by modeling domain transitions as dedicated sub-resources instead of appending custom action verbs to existing controllers:

- Prefer `POST /posts/{post}/publication` (`postPublicationHandler.store`) and `DELETE /posts/{post}/publication` (`postPublicationHandler.destroy`) over `/posts/{post}/publish` and `/posts/{post}/unpublish`.
- Prefer `POST /runs/{run}/cancellation` (`runCancellationHandler.store`) over `/runs/{run}/cancel`.

Every handler receives an explicit `RequestContext` (`ctx.request`, `ctx.params`, `ctx.query`, `ctx.body`, `ctx.user`, `ctx.wantsJson`) and acquires domain services via `yield*` from Effect `Context`—never from ambient globals.

## React-Free `EffusePage` SSR & Client Visits (`effect/ui/html`)

`EffusePage` (`@openagentsinc/effuse/server` paired with `@openagentsinc/effuse/page` in the browser) renders server-driven views directly on `effect/ui/html` with **zero virtual-DOM framework bytes**:

1. **Initial Full-Document SSR:** On a standard browser `GET`, `EffusePage.render(ctx, props)` validates `props` against `propsSchema`, renders `<!doctype html>` with `<html lang="en" data-theme="dark">`, injects hashed Vite CSS/JS entry tags from `.vite/manifest.json`, renders the `effect/ui/html` body, and embeds the typed page envelope inside `<script id="__EFFUSE_PAGE__" type="application/json">` with HTML-safe `<`/`>`/`&` escaping.
2. **Subsequent `X-Effuse: true` JSON Visits:** When navigating via client links or form submissions (`@openagentsinc/effuse/page`), the browser sends `X-Effuse: true` and `X-Effuse-Version: <assetHash>`, receiving `{ component, props, url, version }` JSON without re-parsing `<head>` stylesheets.
3. **Asset Version Mismatch (`409 Conflict`):** If `X-Effuse-Version` differs from the active server asset version after a deployment, Effuse responds with `409 Conflict` and `X-Effuse-Location: <url>` so the client performs a clean full-document reload at a safe navigation boundary.

```ts
import { Schema } from "effect"
import type { Html } from "effect/ui/html"
import { EffusePage } from "@openagentsinc/effuse/server"

export const ChirpItemSchema = Schema.Struct({
  id: Schema.String,
  authorHandle: Schema.String,
  body: Schema.String
})

export const ChirpsIndexProps = Schema.Struct({
  chirps: Schema.Array(ChirpItemSchema),
  creditBalanceFormatted: Schema.String
})
export type ChirpsIndexProps = Schema.Schema.Type<typeof ChirpsIndexProps>

export const ChirpsIndexPage = EffusePage.define({
  component: "chirps/index",
  title: "Chirps",
  propsSchema: ChirpsIndexProps,
  render: <Msg>(h: Html.H<Msg>, props: ChirpsIndexProps) =>
    h.main.class("mx-auto flex max-w-2xl flex-col gap-6 px-6 py-10").children(
      h.header.class("flex items-center justify-between").children(
        h.h1.class("text-xl font-medium").children("Chirps"),
        h.span.class("text-sm").children(`Credits: ${props.creditBalanceFormatted}`)
      ),
      h.ul.class("flex flex-col gap-3").children(
        ...props.chirps.map((chirp) =>
          h.li.key(chirp.id).class("rounded border p-4").children(
            h.p.class("text-sm font-medium").children(chirp.authorHandle),
            h.p.class("mt-1").children(chirp.body)
          )
        )
      )
    )
})
```

## Shared, Partial & Deferred Props

- **Shared Props (`EffusePage.shared`):** Automatically attach `Schema`-validated session metadata (such as current user summary, CSRF token, and flash notices) to every `EffusePage` response in a group.
- **Partial Reloads (`X-Effuse-Partial-Data` & `X-Effuse-Partial-Component`):** Wrap expensive prop computations in `EffusePage.lazy(() => Effect)` or filter standard props by comma-separated field names so polling or filter updates evaluate only requested keys.
- **Deferred Props (`EffusePage.defer`):** Render the initial HTML shell immediately on first paint and load heavy analytics or vector-similarity panels in a follow-up `X-Effuse-Partial-Data` request once interactive.

```ts
import { Effect } from "effect"
import { EffusePage, type RequestContext } from "@openagentsinc/effuse/server"
import { ChirpsIndexPage } from "../pages/ChirpsIndexPage.js"

export const listChirpsPage = Effect.fn("chirpsHandler.index")(function* (ctx: RequestContext) {
  const chirps = [{ id: "chp_1", authorHandle: "@ada", body: "Deterministic Effect 4.2.0 SSR." }]
  return yield* ChirpsIndexPage.render(ctx, {
    chirps,
    creditBalanceFormatted: "$10.00",
    ...EffusePage.extra({
      analytics: EffusePage.defer(() => Effect.succeed({ views24h: 128 }))
    })
  })
})
```

See [Isomorphic Validation & Precognition](./validation.md) for live form validation on `store`/`update` handlers and [Responses](./responses.md) for content negotiation.
