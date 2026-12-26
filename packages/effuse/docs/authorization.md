# Authorization & Policies

Effuse centralizes resource access control in pure, testable `Policy.define` modules (`policy.ts` in `@openagentsinc/effuse/server`) evaluated explicitly via `Policy.authorize`—never scattered as ad-hoc `if (user.id !== chirp.authorId)` checks across handlers, workflows, and AI tools.

## Defining a Model Policy (`Policy.define`)

Each ability function receives `(actor, resource)` (or `(actor)` for collection-level abilities such as `viewAny` and `create`) and returns a `boolean`, a `PolicyDecision` (`Policy.allow()` / `Policy.deny("reason")`), or an `Effect.Effect<boolean | PolicyDecision, never, R>`:

```ts
import { Effect } from "effect"
import { Policy } from "@openagentsinc/effuse/server"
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
      Effect.succeed(
        actor.role === "owner" || actor.role === "admin" || actor.role === "billing"
      ),
    view: (actor, invoice) =>
      Effect.succeed(actor.accountId === invoice.accountId),
    create: (actor) =>
      Effect.succeed(actor.role === "owner" || actor.role === "billing"),
    update: (actor, invoice) =>
      Effect.succeed(
        actor.accountId === invoice.accountId &&
          invoice.status === "draft" &&
          (actor.role === "owner" || actor.role === "billing")
      ),
    delete: (actor, invoice) =>
      Effect.succeed(
        actor.accountId === invoice.accountId &&
          invoice.status === "draft" &&
          actor.role === "owner"
      )
  }
)
```

## Enforcing Policies in Handlers (`Policy.authorize`)

`Policy.authorize(actor, PolicyDef, ability, resource)` fails the Effect fiber with a typed `AuthorizationError` (`403 Forbidden`) when denied, or returns `void` when permitted. Use `Policy.allows` / `Policy.denies` when computing boolean UI flags (such as `canEdit`) for `EffusePage` props:

```ts
import { Effect } from "effect"
import { EffuseResponse, Policy, type RequestContext } from "@openagentsinc/effuse/server"
import { CreditInvoice } from "../models/CreditInvoice.js"
import { CreditInvoicePolicy, type AuthenticatedActor } from "../policies/CreditInvoicePolicy.js"

export const showInvoice = Effect.fn("invoicesHandler.show")(function* (ctx: RequestContext) {
  const actor = ctx.user as AuthenticatedActor | null
  if (!actor) {
    return EffuseResponse.json({ message: "Unauthenticated." }, { status: 401 })
  }
  const invoice = yield* CreditInvoice.findOrFail(ctx.params["invoice"] ?? "")

  yield* Policy.authorize(actor, CreditInvoicePolicy, "view", invoice)
  const canEdit = yield* Policy.allows(actor, CreditInvoicePolicy, "update", invoice)

  return EffuseResponse.json({
    invoice: CreditInvoice.toPublic(invoice),
    canEdit,
    amountFormatted: `$${(invoice.amountUsdCents / 100).toFixed(2)}`
  })
})
```

## Route-Level Policy Middleware

Attach `Policy.middleware(CreditInvoicePolicy, "view", "invoice")` directly onto routes using route-model binding so unauthorized requests fail before entering the handler body.

## Re-Authorization Across Async Boundaries (Workflows & AI Tools)

User roles, organization memberships, and invoice states can change while a durable workflow waits on a human approval token (`run.createToken` / `run.waitForToken`). Effuse enforces a strict security invariant:

> **Approval is confirmation, NOT authorization.**

Whenever a suspended [Workflow](./workflows.md) or [AI Agent Tool](./ai.md) (`Tool.make({ needsApproval: true, authorize })`) resumes after human confirmation, Effuse **re-loads the current actor permissions and re-runs `authorize` (`Policy.authorize`) immediately before executing the tool or mutation**. If the user's billing role was revoked while the approval prompt was pending, execution fails safely with `ToolAuthorizationError` / `AuthorizationError`.

See [Authentication](./authentication.md) for actor resolution and [AI Agents, Tools & Vector Search](./ai.md) for tool `authorize` hooks.
