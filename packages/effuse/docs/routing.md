# Routing

`EffuseRouter` (`@openagentsinc/effuse/server`) compiles declarative HTTP routes, RESTful resource tables, middleware groups, and scoped route-model bindings into a deterministic dispatch tree validated at boot before any socket opens.

## Registering Routes & Resource Tables

Prefer `router.resource` over ad-hoc verb URLs so every domain noun exposes predictable RESTful endpoints:

| Resource Action | HTTP Method | URI Pattern | Handler Method |
| --- | --- | --- | --- |
| `index` | `GET` | `/chirps` | `chirpsHandler.index` |
| `create` | `GET` | `/chirps/create` | `chirpsHandler.create` |
| `store` | `POST` | `/chirps` | `chirpsHandler.store` |
| `show` | `GET` | `/chirps/{chirp}` | `chirpsHandler.show` |
| `edit` | `GET` | `/chirps/{chirp}/edit` | `chirpsHandler.edit` |
| `update` | `PUT` \| `PATCH` | `/chirps/{chirp}` | `chirpsHandler.update` |
| `destroy` | `DELETE` | `/chirps/{chirp}` | `chirpsHandler.destroy` |

```ts
import { EffuseApp, EffuseResponse } from "@openagentsinc/effuse/server"
import { chirpsHandler } from "./handlers/chirps.js"
import { userChirpsHandler } from "./handlers/userChirps.js"

export const app = EffuseApp.define({
  routes: (router) => {
    // Pre-middleware liveness check (zero session/DB overhead)
    router.health("/up")

    // Browser SSR + Precognition routes
    router.group({ middleware: ["web"] }, (web) => {
      web.get("/", () => EffuseResponse.redirect("/chirps"))
      web.resource("/chirps", chirpsHandler)
    })

    // Versioned API prefix + middleware group
    router.prefix("/api/v1", (v1) => {
      v1.group({ middleware: ["api", "auth:pat"] }, (api) => {
        api.resource("/users/{user}/chirps", userChirpsHandler, {
          only: ["index", "show", "store", "destroy"]
        })
      })
    })
  }
})
```

## HTTP Compliance: `405 Method Not Allowed` & `OPTIONS`

When a path matches one or more registered routes (for example `GET /chirps` and `POST /chirps`) and a client sends an unregistered method (`DELETE /chirps`), `EffuseRouter` automatically returns `405 Method Not Allowed` with a deterministic `Allow: GET, HEAD, OPTIONS, POST` header. Unbound `OPTIONS` requests on matched paths return `200 OK` with the same `Allow` header.

Duplicate `(method, normalizedPath)` registrations (such as `/users/{id}` colliding with `/users/{user}`) fail upfront during `EffuseApp.define` boot validation (`EffuseBootValidationError`).

## Scoped Route-Model Binding

Nested resource parameters automatically scope child lookups to their parent model or active tenant so horizontal privilege escalation (`IDOR`) fails with `404 Not Found` before handler logic runs.

In `/users/{user}/chirps/{chirp}`, resolving `{chirp}` executes `WHERE chirps.id = $1 AND chirps.user_id = $2` against the already-bound `{user}` record. Custom binding keys (`{post:slug}`) remain scoped to the parent relation (`user.posts().where("slug", slug)`).

## HMAC-Signed & Expiring URLs (`signedUrl` & `verifySignedUrl`)

Generate tamper-proof links for email verification, invoice downloads, and durable workflow resume webhooks using `signedUrl` (keyed by `APP_KEY` + `APP_PREVIOUS_KEYS` rotation ring):

```ts
import { Effect } from "effect"
import { EffuseResponse, signedUrl, verifySignedUrl, type EffuseRouter } from "@openagentsinc/effuse/server"

export const createInvoiceDownloadUrl = (invoiceId: string) =>
  signedUrl(`/invoices/${invoiceId}/download`, {
    expiresInMs: 15 * 60 * 1_000,
    query: { currency: "USD" }
  })

export const registerSignedInvoiceRoutes = (router: EffuseRouter): void => {
  router.get("/invoices/{invoice}/download", (ctx) =>
    Effect.gen(function* () {
      yield* verifySignedUrl(ctx.request)
      return EffuseResponse.json({
        invoiceId: ctx.params["invoice"],
        amountFormatted: "$10.00"
      })
    })
  )
}
```

## Inspecting Routes (`effuse route:list`)

Run `effuse route:list` during development or `effuse route:list --json` inside coding-agent workflows to emit a single-line JSON manifest of every registered method, pattern, middleware stack, and handler name.

See [Resource Handlers & `EffusePage`](./handlers.md) and [Middleware](./middleware.md) for request execution details.
