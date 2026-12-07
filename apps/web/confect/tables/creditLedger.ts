import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Append-only USD-micro credit ledger for exact accounting conservation (#14229).
 *
 * Every credit balance mutation (grant, starter upgrade, hosted inference debit,
 * or managed cloud/sandbox turn debit) appends an immutable row inside the SAME
 * Convex ACID transaction that updates `creditGrants` / `accountBalances`:
 *   - `kind: "grant"` -> `deltaMicros > 0`
 *   - `kind: "debit"` -> `deltaMicros < 0`
 *   - `balanceAfterMicros` records the resulting active balance in USD micros.
 *
 * Debit rows also store exact token counts (`inputTokens`, `outputTokens`,
 * `cachedTokens`, `reasoningTokens`) so `GET /api/v1/usage/summary` aggregates
 * real today/month tokens and USD-micro spend from a single indexed query.
 */
export const CreditLedgerEntryKind = Schema.Literals(["grant", "debit"]);
export type CreditLedgerEntryKind = typeof CreditLedgerEntryKind.Type;

export default Table.make(() =>
  Schema.Struct({
    entryId: Schema.String,
    accountId: Schema.String,
    teamId: Schema.optional(Schema.String),
    actorAccountId: Schema.optional(Schema.String),
    kind: CreditLedgerEntryKind,
    deltaMicros: Schema.Number,
    amountMicros: Schema.Number,
    balanceAfterMicros: Schema.Number,
    reason: Schema.String,
    model: Schema.optional(Schema.String),
    conversationId: Schema.optional(Schema.String),
    turnId: Schema.optional(Schema.String),
    grantId: Schema.optional(Schema.String),
    stopReason: Schema.optional(Schema.String),
    inputTokens: Schema.optional(Schema.Number),
    outputTokens: Schema.optional(Schema.Number),
    cachedTokens: Schema.optional(Schema.Number),
    reasoningTokens: Schema.optional(Schema.Number),
    createdAtMs: Schema.Number,
  }),
)
  .index("by_account_created", ["accountId", "createdAtMs"])
  .index("by_account_turn", ["accountId", "turnId"])
  .index("by_entryId", ["entryId"]);
