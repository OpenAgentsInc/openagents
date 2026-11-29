import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import memoryEventsTable from "./_generated/tables/memoryEvents";
import memoryFactsTable from "./_generated/tables/memoryFacts";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  MemoryChainVerificationSchema,
  MemoryConflictSummarySchema,
  MemoryReviseReasonSchema,
  MemoryScopeSchema,
  MemoryScopeTargetSchema,
  MemorySourceKindSchema,
  MemoryVerifyStatusSchema,
} from "./shared/memory";

export class MemorySecretDetectedError extends Schema.TaggedError<
  MemorySecretDetectedError,
  { readonly brand: unique symbol }
>()("MemorySecretDetectedError", {
  rule: Schema.String,
  field: Schema.String,
  reason: Schema.String,
}) {}

export class InvalidMemoryInputError extends Schema.TaggedError<
  InvalidMemoryInputError,
  { readonly brand: unique symbol }
>()("InvalidMemoryInputError", {
  code: Schema.String,
  reason: Schema.String,
}) {}

export class MemoryFactNotFoundError extends Schema.TaggedError<
  MemoryFactNotFoundError,
  { readonly brand: unique symbol }
>()("MemoryFactNotFoundError", {
  scope: MemoryScopeSchema,
  ownerKey: Schema.String,
  key: Schema.String,
}) {}

export class MemoryIntegrityError extends Schema.TaggedError<
  MemoryIntegrityError,
  { readonly brand: unique symbol }
>()("MemoryIntegrityError", {
  status: MemoryVerifyStatusSchema,
  index: Schema.Number,
  reason: Schema.String,
}) {}

export const MemoryLedgerErrorUnion = Schema.Union([
  MemorySecretDetectedError,
  InvalidMemoryInputError,
  MemoryFactNotFoundError,
  MemoryIntegrityError,
]);
export type MemoryLedgerError = typeof MemoryLedgerErrorUnion.Type;

export const MemoryWriteReceiptDocSchema = Schema.Struct({
  ok: Schema.Literal(true),
  op: Schema.Literals(["remember", "revise"]),
  fact: memoryFactsTable.Doc,
  event: memoryEventsTable.Doc,
  conflict: Schema.Boolean,
  conflictingFactIds: Schema.Array(Schema.String),
  supersededFactIds: Schema.Array(Schema.String),
  digestPrefix: Schema.String,
});
export type MemoryWriteReceiptDoc = typeof MemoryWriteReceiptDocSchema.Type;

export const MemoryForgetReceiptDocSchema = Schema.Struct({
  ok: Schema.Literal(true),
  op: Schema.Literal("forget"),
  scope: MemoryScopeSchema,
  ownerKey: Schema.String,
  key: Schema.String,
  event: memoryEventsTable.Doc,
  redactedEventCount: Schema.Number,
  forgottenFactCount: Schema.Number,
  chainVerified: Schema.Boolean,
  digestPrefix: Schema.String,
});
export type MemoryForgetReceiptDoc = typeof MemoryForgetReceiptDocSchema.Type;

export const RankedMemoryFactDocSchema = Schema.Struct({
  fact: memoryFactsTable.Doc,
  score: Schema.Number,
});
export type RankedMemoryFactDoc = typeof RankedMemoryFactDocSchema.Type;

export const MemorySearchResultDocSchema = Schema.Struct({
  facts: Schema.Array(RankedMemoryFactDocSchema),
  conflicts: Schema.Array(MemoryConflictSummarySchema),
  conflictKeys: Schema.Array(Schema.String),
  totalActive: Schema.Number,
});
export type MemorySearchResultDoc = typeof MemorySearchResultDocSchema.Type;

const rememberArgs = {
  scope: MemoryScopeSchema,
  ownerKey: Schema.optional(Schema.String),
  key: Schema.String,
  text: Schema.String,
  sourceKind: Schema.optional(MemorySourceKindSchema),
  sourceRef: Schema.optional(Schema.String),
  sourceConversationId: Schema.optional(Schema.String),
  sourceTurnId: Schema.optional(Schema.String),
  citationRef: Schema.optional(Schema.String),
  validFromMs: Schema.optional(Schema.Number),
  validUntilMs: Schema.optional(Schema.Number),
  ttlMs: Schema.optional(Schema.Number),
  nowMs: Schema.optional(Schema.Number),
};

const reviseArgs = {
  scope: MemoryScopeSchema,
  ownerKey: Schema.optional(Schema.String),
  key: Schema.String,
  text: Schema.String,
  reason: MemoryReviseReasonSchema,
  sourceKind: Schema.optional(MemorySourceKindSchema),
  sourceRef: Schema.optional(Schema.String),
  sourceConversationId: Schema.optional(Schema.String),
  sourceTurnId: Schema.optional(Schema.String),
  citationRef: Schema.optional(Schema.String),
  validFromMs: Schema.optional(Schema.Number),
  validUntilMs: Schema.optional(Schema.Number),
  ttlMs: Schema.optional(Schema.Number),
  nowMs: Schema.optional(Schema.Number),
};

const forgetArgs = {
  scope: MemoryScopeSchema,
  ownerKey: Schema.optional(Schema.String),
  key: Schema.String,
  sourceRef: Schema.optional(Schema.String),
  sourceConversationId: Schema.optional(Schema.String),
  sourceTurnId: Schema.optional(Schema.String),
  nowMs: Schema.optional(Schema.Number),
};

const searchArgs = {
  scope: Schema.optional(MemoryScopeSchema),
  ownerKey: Schema.optional(Schema.String),
  scopes: Schema.optional(Schema.Array(MemoryScopeTargetSchema)),
  query: Schema.optional(Schema.String),
  nowMs: Schema.optional(Schema.Number),
  limit: Schema.optional(Schema.Number),
};

const verifyArgs = {
  scope: MemoryScopeSchema,
  ownerKey: Schema.optional(Schema.String),
};

export default GroupSpec.make()
  // ---- Public authenticated queries & mutations ----
  .addFunction(
    FunctionSpec.publicMutation({
      name: "rememberFact",
      args: () => rememberArgs,
      returns: () => MemoryWriteReceiptDocSchema,
      error: () => MemoryLedgerErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "reviseFact",
      args: () => reviseArgs,
      returns: () => MemoryWriteReceiptDocSchema,
      error: () => MemoryLedgerErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "forgetFact",
      args: () => forgetArgs,
      returns: () => MemoryForgetReceiptDocSchema,
      error: () => MemoryLedgerErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "searchFacts",
      args: () => searchArgs,
      returns: () => MemorySearchResultDocSchema,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "verifyMemoryChain",
      args: () => verifyArgs,
      returns: () => MemoryChainVerificationSchema,
      error: () => InvalidMemoryInputError,
    }).middleware(RequireAccount),
  )
  // ---- Internal server bridge for REST/SSR parity ----
  .addFunction(
    FunctionSpec.internalMutation({
      name: "rememberFactInternal",
      args: () => ({
        accountId: Schema.String,
        ...rememberArgs,
      }),
      returns: () => MemoryWriteReceiptDocSchema,
      error: () => MemoryLedgerErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "reviseFactInternal",
      args: () => ({
        accountId: Schema.String,
        ...reviseArgs,
      }),
      returns: () => MemoryWriteReceiptDocSchema,
      error: () => MemoryLedgerErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "forgetFactInternal",
      args: () => ({
        accountId: Schema.String,
        ...forgetArgs,
      }),
      returns: () => MemoryForgetReceiptDocSchema,
      error: () => MemoryLedgerErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "searchFactsInternal",
      args: () => ({
        accountId: Schema.String,
        ...searchArgs,
      }),
      returns: () => MemorySearchResultDocSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "verifyMemoryChainInternal",
      args: () => ({
        accountId: Schema.String,
        ...verifyArgs,
      }),
      returns: () => MemoryChainVerificationSchema,
      error: () => InvalidMemoryInputError,
    }),
  );
