import { MiddlewareSpec } from "@confect/core";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";

export interface CurrentAccountShape {
  readonly accountId: string;
  readonly sid: string;
  readonly trust: string;
  readonly email?: string;
  readonly orgId?: string;
}

export class CurrentAccount extends Context.Service<
  CurrentAccount,
  CurrentAccountShape
>()("openagents/confect/middleware/RequireAccount.spec/CurrentAccount") {}

export class UnauthenticatedError extends Schema.TaggedError<
  UnauthenticatedError,
  { readonly brand: unique symbol }
>()("UnauthenticatedError", {
  reason: Schema.optional(Schema.String),
}) {}

export class SessionRevokedError extends Schema.TaggedError<
  SessionRevokedError,
  { readonly brand: unique symbol }
>()("SessionRevokedError", {
  sid: Schema.String,
  revokedAtMs: Schema.Number,
}) {}

export const RequireAccountError = Schema.Union([
  UnauthenticatedError,
  SessionRevokedError,
]);
export type RequireAccountError = typeof RequireAccountError.Type;

/**
 * Verifies the caller's Option A1 Custom JWT (`sub: "acct_..."`), enforces
 * instant session revocation against `revokedSessions` by `sid`, and provides
 * `CurrentAccount` to every downstream handler.
 */
export default class RequireAccount extends MiddlewareSpec.MiddlewareSpec<
  RequireAccount,
  { provides: CurrentAccount }
>()("RequireAccount", {
  error: () => RequireAccountError,
  functionTypes: { query: true, mutation: true, action: true },
}) {}
