# Authorization & Policies

Coalesce centralizes resource access control in pure, testable `Policy.define` modules (`policy.ts` in `@openagentsinc/coalesce/server`) evaluated explicitly via `Policy.authorize`—never scattered as ad-hoc `if (user.id !== post.userId)` checks across handlers, workflows, and AI tools.

## Defining a Model Policy (`Policy.define`)

Each ability function receives `(actor, resource)` (or `(actor)` for collection-level abilities such as `viewAny` and `create`) and returns either a `boolean`, a `PolicyDecision` (`Policy.allow()` / `Policy.deny("reason")`), or an `Effect.Effect<boolean | PolicyDecision, never, R>`:

```ts
import { Policy } from "@openagentsinc/coalesce/server"
import type { CreditInvoiceRow } from "../models/CreditInvoice.js"

export interface AuthenticatedActor {
  readonly id: string
  readonly accountId: string
  readonly role: "owner" | "admin" | "member" | "billing"
  readonly tokenAbilities?: ReadonlyArray<string> | undefined
}

export const CreditInvoicePolicy = Policy.define<AuthenticatedActor, CreditInvoiceRow>(
  "CreditInvoice",
  {
    before: (actor) => {
      // Optional super-check; return undefined to fall through to specific ability rules
      if (actor.tokenAbilities && !actor.tokenAbilities.includes("billing:access")) {
        return Policy.deny("Token lacks billing:access scope.")
      }
      return undefined
    },
    viewAny: (actor) =>
      actor.role === "owner" || actor.role === "admin" || actor.role === "billing",
    view: (actor, invoice) =>
      actor.accountId === invoice.accountId,
    create: (actor) =>
      actor.role === "owner" || actor.role === "billing",
    update: (actor, invoice) =>
      actor.accountId === invoice.accountId &&
      invoice.status === "draft" &&
      (actor.role === "owner" || actor.role === "billing"),
    delete: (actor, invoice) =>
      actor.accountId === invoice.accountId &&
      invoice.status === "draft" &&
      actor.role === "owner"
  }
)
```

## Enforcing Policies in Handlers (`Policy.authorize`)

`Policy.authorize(ctx, PolicyDef, ability, resource)` fails the Effect fiber with a typed `AuthorizationError` (`403 Forbidden`) when denied, or returns `void` when permitted. Use `Policy.allows` / `Policy.denies` when computing boolean UI flags (such as `canVoidInvoice`) for `CoalescePage` props:

```ts
import { Effect } from "effect"
import { Policy, ResourceHandler } from "@openagentsinc/coalesce/server"
import { CreditInvoice } from "../models/CreditInvoice.js"
import { CreditInvoicePolicy, type AuthenticatedActor } from "../policies/CreditInvoicePolicy.js"

export const invoicesHandler = ResourceHandler.make({
  show: (ctx) =>
    Effect.gen(function* () {
      const actor = yield* ctx.auth.requireActor<AuthenticatedActor>()
      const invoice = yield* CreditInvoice.query()
        .where("id", ctx.params["invoice"] ?? "")
        .firstOrFail()

      yield* Policy.authorize(actor, CreditInvoicePolicy, "view", invoice)
      const canEdit = yield* Policy.allows(actor, CreditInvoicePolicy, "update", invoice)

      return yield* ctx.json({
        invoice: CreditInvoice.toPublic(invoice),
        canEdit,
        amountFormatted: `$${(invoice.amountUsdCents / 100).toFixed(2)}`
      })
    })
})
```

## Route-Level Policy Middleware

Attach `Policy.middleware(CreditInvoicePolicy, "view", "invoice")` directly onto routes using route-model binding so unauthorized requests fail before entering the handler body.

## Re-Authorization Across Async Boundaries (Workflows & AI Tools)

User roles, organization memberships, and invoice states can change while a durable workflow waits on a human approval token (`run.createToken`). Coalesce enforces a strict security invariant:

> **Approval is confirmation, NOT authorization.**

Whenever a suspended [Workflow](./workflows.md) or [Psionic AI Tool](./psionic-ai.md) (`Tool.make({ needsApproval: true, authorize })`) resumes after human confirmation, Coalesce **re-loads the current actor permissions and re-runs `authorize` (`Policy.authorize`) immediately before executing the tool or mutation**. If the user's billing role was revoked while the approval prompt was pending, execution fails safely with `AuthorizationError`.

See [Authentication](./authentication.md) for actor resolution and [3-Tier Psionic AI](./psionic-ai.md) for tool `authorize` hooks.
