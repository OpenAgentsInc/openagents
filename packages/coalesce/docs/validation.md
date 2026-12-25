# Isomorphic Validation & Precognition

Coalesce unifies server input validation, live as-you-type form feedback, and client TypeScript types around **one shared `Effect.Schema` definition** (`validation.ts` in `@openagentsinc/coalesce/server`).

## Shared Schemas & `validateInput`

Author input schemas in `shared/schemas/*` (zero server imports) and call `validateInput(schema, payload)` inside handlers or services. When decoding fails, `validateInput` yields a typed `ValidationError` (`422 Unprocessable Content`) formatted as `{ message: string, errors: Record<string, ReadonlyArray<string>> }`:

```ts
import { Effect, Schema } from "effect"
import { validateInput, ValidationError } from "@openagentsinc/coalesce/server"

export const CreateProjectSchema = Schema.Struct({
  slug: Schema.String.pipe(
    Schema.pattern(/^[a-z0-9-]{3,40}$/),
    Schema.annotations({ message: () => "Use 3–40 lowercase letters, digits, or hyphens." })
  ),
  budgetUsdCents: Schema.Number.pipe(
    Schema.int(),
    Schema.between(500, 100_000) // $5.00 to $1,000.00 USD
  ),
  tags: Schema.Array(Schema.String.pipe(Schema.minLength(1), Schema.maxLength(24)))
})

export type CreateProjectInput = typeof CreateProjectSchema.Type

export const parseProjectPayload = (
  raw: unknown
): Effect.Effect<CreateProjectInput, ValidationError> =>
  validateInput(CreateProjectSchema, raw)
```

Example `422 Unprocessable Content` response body:

```json
{
  "message": "Use 3–40 lowercase letters, digits, or hyphens. (and 1 more error)",
  "errors": {
    "slug": ["Use 3–40 lowercase letters, digits, or hyphens."],
    "budgetUsdCents": ["Expected an integer between 500 and 100000."]
  }
}
```

## Live Form Validation with Regex-Free `precognitive(schema)`

The `precognitive(schema)` middleware implements the Precognition wire protocol so `@openagentsinc/ui` forms can validate individual fields against full server rules (including database uniqueness checks and rate-limited policies) **without executing the route handler or mutating state**:

1. **Detection:** Activates when the incoming request carries header `Precognition: true`. Standard submissions omit `Precognition: true` and proceed into the handler after schema validation.
2. **Regex-Free `Precognition-Validate-Only` Filtering:** When the client sends `Precognition-Validate-Only: slug,tags.*`, Coalesce filters reported error paths using **deterministic dot-segment and `*` wildcard matching—with zero dynamic `new RegExp(...)` compilation**—eliminating ReDoS CPU spikes on crafted header strings.
3. **Short-Circuit Outcomes:**
   - **Valid:** Returns `204 No Content` with headers `Precognition: true`, `Precognition-Success: true`, and `Vary: Precognition` (never running `store`/`update` handler code).
   - **Invalid:** Returns `422 Unprocessable Content` with headers `Precognition: true` and `Vary: Precognition` plus `{ message, errors }` restricted to the requested `Precognition-Validate-Only` paths.

```ts
import { Effect } from "effect"
import {
  Db,
  precognitive,
  ResourceHandler,
  validateInput,
  ValidationError,
  type CoalesceRouter
} from "@openagentsinc/coalesce/server"
import { CreateProjectSchema } from "../../shared/schemas/project.js"

const verifySlugUnique = (slug: string) =>
  Effect.gen(function* () {
    const db = yield* Db
    const existing = yield* db.scalar<number>(
      "SELECT COUNT(1) FROM projects WHERE slug = $1",
      [slug]
    )
    if (existing > 0) {
      return yield* new ValidationError({
        message: "Project slug is already taken.",
        errors: { slug: ["Project slug is already taken."] }
      })
    }
  })

export const projectsHandler = ResourceHandler.make({
  store: (ctx) =>
    Effect.gen(function* () {
      const input = yield* validateInput(CreateProjectSchema, ctx.body)
      yield* verifySlugUnique(input.slug)
      const db = yield* Db
      yield* db.exec(
        "INSERT INTO projects (slug, budget_usd_cents) VALUES ($1, $2)",
        [input.slug, input.budgetUsdCents]
      )
      return yield* ctx.redirect(`/projects/${input.slug}`, { status: 303 })
    })
})

export const registerProjectRoutes = (router: CoalesceRouter): void => {
  router.post("/projects", projectsHandler.store, {
    middleware: [
      precognitive(CreateProjectSchema, {
        refine: (input) => verifySlugUnique(input.slug)
      })
    ]
  })
}
```

## Security Guidelines for Precognitive Endpoints

- Always place authentication (`auth:session` or `auth:pat`) and `RateLimit` middleware **ahead** of `precognitive(...)` so unauthenticated callers cannot enumerate existing emails or slugs.
- Keep `refine` hooks strictly read-only (`SELECT` queries only—never send emails, charge credits, or enqueue jobs inside a precognitive validator).

See [Requests](./requests.md) for parser limits and [Error Handling](./errors.md) for `422` rendering in `CoalescePage` visits.
