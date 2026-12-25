# Resource Handlers & `CoalescePage` SSR

Coalesce handlers are pure Effect functions (`(ctx: RequestContext) => Effect.Effect<CoalesceResponse, E, R>`) organized around RESTful resources (`index`, `create`, `store`, `show`, `edit`, `update`, `destroy`).

## Resource-Oriented Design: Sub-Resources Over Custom Verbs

Keep handlers small and uniform by modeling domain transitions as dedicated sub-resources instead of appending custom action verbs to existing controllers:

- Prefer `POST /posts/{post}/publication` (`postPublicationHandler.store`) and `DELETE /posts/{post}/publication` (`postPublicationHandler.destroy`) over `/posts/{post}/publish` and `/posts/{post}/unpublish`.
- Prefer `POST /runs/{run}/cancellation` (`runCancellationHandler.store`) over `/runs/{run}/cancel`.

Every handler receives an explicit `RequestContext` (`ctx.request`, `ctx.params`, `ctx.auth`, `ctx.page`, `ctx.json`, `ctx.redirect`) and acquires domain services via `yield*` from Effect `Context`—never from ambient globals.

## Zero-Virtual-DOM `CoalescePage` SSR & Client Visits

`CoalescePage` (`@openagentsinc/coalesce/server`) renders server-driven views directly on `effect/ui/html` and `@openagentsinc/ui` with **zero virtual-DOM framework bytes**:

1. **Initial Full-Document SSR:** On a standard browser `GET`, `ctx.page(PostsIndexPage, props)` validates `props` against `propsSchema`, renders `<!doctype html>` with `<html lang="en" data-color-theme="psionic">`, injects hashed Vite Plus (`vp`) CSS/JS entry tags from the build manifest, renders the `@openagentsinc/ui` HTML body, and embeds the typed page state inside `<script id="__COALESCE_PAGE__" type="application/json">`.
2. **Subsequent `X-Coalesce: true` JSON Visits:** When navigating via client links or form submissions, the client sends `X-Coalesce: true` and `X-Coalesce-Version: <assetHash>`, receiving `{ component, props, url, version }` JSON without re-parsing `<head>` stylesheets or tearing down persistent `<GpuCanvas>`/`GpuDeviceService` state.
3. **Asset & `PMU1` OTA Version Mismatch (`409 Conflict`):** If `X-Coalesce-Version` differs from the active server asset manifest, Coalesce responds with `409 Conflict` and `X-Coalesce-Location: <url>` so the client performs a clean full-document reload at a safe navigation boundary.

```ts
// shared/schemas/postsPage.ts
import { Schema } from "effect"

export const PostSummarySchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  authorHandle: Schema.String
})

export const PostsIndexProps = Schema.Struct({
  posts: Schema.Array(PostSummarySchema),
  creditBalanceFormatted: Schema.String
})
export type PostsIndexProps = typeof PostsIndexProps.Type
```

```ts
// client/pages/PostsIndexPage.ts
import { CoalescePage } from "@openagentsinc/coalesce/server"
import { InlinePair, Row, RowList } from "@openagentsinc/ui"
import { PostsIndexProps } from "../../shared/schemas/postsPage.js"

export const PostsIndexPage = CoalescePage.define({
  component: "posts/index",
  propsSchema: PostsIndexProps,
  render: (h, props) =>
    h.main.class("oa-page").children(
      InlinePair(h, {
        primary: "Credits",
        separator: "·",
        muted: props.creditBalanceFormatted
      }),
      RowList(h, {
        label: "Published posts",
        children: props.posts.map((post) =>
          Row(h, {
            key: post.id,
            href: `/posts/${post.id}`,
            pair: {
              primary: post.title,
              separator: "·",
              muted: post.authorHandle
            }
          })
        )
      })
    )
})
```

## Shared, Partial & Deferred Props

- **Shared Props (`router.share`):** Automatically attach `Schema`-validated session metadata (such as current user summary, CSRF token, and flash alerts) to every `CoalescePage` response in a group.
- **Partial Reloads (`X-Coalesce-Partial-Data` & `X-Coalesce-Partial-Component`):** Wrap expensive prop computations in `CoalescePage.lazy(() => Effect)` or filter standard props by comma-separated field names so polling or filter updates evaluate only requested keys.
- **Deferred Props (`CoalescePage.defer`):** Render the initial shell immediately on first paint and stream heavy analytics or vector-similarity panels in a follow-up `X-Coalesce-Partial-Data` request once interactive.

```ts
import { Effect } from "effect"
import { CoalescePage, ResourceHandler } from "@openagentsinc/coalesce/server"
import { PostsIndexPage } from "../../client/pages/PostsIndexPage.js"

export const postsHandler = ResourceHandler.make({
  index: (ctx) =>
    Effect.gen(function* () {
      const posts = [{ id: "post_1", title: "Shipped Wave C8", authorHandle: "@ada" }]
      return yield* ctx.page(PostsIndexPage, {
        posts,
        creditBalanceFormatted: "$10.00",
        ...CoalescePage.extra({
          analytics: CoalescePage.defer(() => Effect.succeed({ views24h: 128 }))
        })
      })
    })
})
```

See [Isomorphic Validation & Precognition](./validation.md) for live form validation on `store`/`update` handlers and [Themes & Typography](../../ui/docs/themes.md) for SSR theme configuration.
