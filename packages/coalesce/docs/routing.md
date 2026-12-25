# Routing

`CoalesceRouter` (`@openagentsinc/coalesce/server`) compiles declarative HTTP routes, resource tables, middleware groups, and scoped route-model bindings into a deterministic radix dispatch tree validated at boot before any socket opens.

## Registering Routes & Resource Tables

Prefer `router.resource` over ad-hoc verb URLs so every domain noun exposes predictable RESTful endpoints:

| Resource Action | HTTP Method | URI Pattern | Handler Method |
| --- | --- | --- | --- |
| `index` | `GET` | `/posts` | `postsHandler.index` |
| `create` | `GET` | `/posts/create` | `postsHandler.create` |
| `store` | `POST` | `/posts` | `postsHandler.store` |
| `show` | `GET` | `/posts/{post}` | `postsHandler.show` |
| `edit` | `GET` | `/posts/{post}/edit` | `postsHandler.edit` |
| `update` | `PUT` \| `PATCH` | `/posts/{post}` | `postsHandler.update` |
| `destroy` | `DELETE` | `/posts/{post}` | `postsHandler.destroy` |

```ts
import { CoalesceApp } from "@openagentsinc/coalesce/server"
import { postsHandler } from "./handlers/posts.js"
import { userPostsHandler } from "./handlers/userPosts.js"

export const app = CoalesceApp.define({
  routes: (router) => {
    // Pre-middleware liveness check (zero session/DB overhead)
    router.health("/up")

    // Browser SSR + Precognition routes
    router.group({ middleware: ["web"] }, (web) => {
      web.get("/", (ctx) => ctx.redirect("/posts"))
      web.resource("/posts", postsHandler)
    })

    // Versioned API prefix + middleware group
    router.prefix("/api/v1", (v1) => {
      v1.group({ middleware: ["api", "auth:pat"] }, (api) => {
        api.resource("/users/{user}/posts", userPostsHandler, {
          only: ["index", "show", "store", "destroy"]
        })
      })
    })
  }
})
```

## HTTP Compliance: `405 Method Not Allowed` & `OPTIONS`

When a path matches one or more registered routes (for example `GET /posts` and `POST /posts`) and a client sends an unregistered method (`DELETE /posts`), `CoalesceRouter` automatically returns `405 Method Not Allowed` with a deterministic `Allow: GET, HEAD, OPTIONS, POST` header. Unbound `OPTIONS` requests on matched paths return `200 OK` with the same `Allow` header.

Duplicate `(method, normalizedPath)` registrations (such as `/users/{id}` colliding with `/users/{user}`) fail upfront during `CoalesceApp.define` boot validation (`CoalesceBootValidationError`).

## Scoped Route-Model Binding

Nested resource parameters automatically scope child lookups to their parent model or active tenant so horizontal privilege escalation (`IDOR`) fails with `404 Not Found` before handler logic runs.

In `/users/{user}/posts/{post}`, resolving `{post}` executes `WHERE posts.id = $1 AND posts.user_id = $2` against the already-bound `{user}` record. Custom binding keys (`{post:slug}`) remain scoped to the parent relation (`user.posts().where("slug", slug)`).

## HMAC-Signed & Expiring URLs (`signedUrl` & `verifySignedUrl`)

Generate tamper-proof links for email verification, invoice downloads, and durable workflow resume webhooks using `signedUrl` (keyed by `APP_KEY` + `APP_PREVIOUS_KEYS` rotation ring):

```ts
import { Effect } from "effect"
import { signedUrl, verifySignedUrl, type CoalesceRouter } from "@openagentsinc/coalesce/server"

export const createInvoiceDownloadUrl = (invoiceId: string) =>
  signedUrl(`/invoices/${invoiceId}/download`, {
    expiresInMs: 15 * 60 * 1_000,
    query: { currency: "USD" }
  })

export const registerSignedInvoiceRoutes = (router: CoalesceRouter): void => {
  router.get("/invoices/{invoice}/download", (ctx) =>
    Effect.gen(function* () {
      yield* verifySignedUrl(ctx.request)
      return yield* ctx.json({ invoiceId: ctx.params["invoice"], amountFormatted: "$10.00" })
    })
  )
}
```

## Inspecting Routes (`coalesce route:list`)

Run `coalesce route:list` during development or `coalesce route:list --json` inside coding-agent workflows to emit a single-line JSON manifest of every registered method, pattern, middleware stack, rate limiter, and handler name.

See [Resource Handlers & `CoalescePage`](./handlers.md) and [Middleware](./middleware.md) for request execution details.
