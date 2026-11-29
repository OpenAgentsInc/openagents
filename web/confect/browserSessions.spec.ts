import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import browserSessionsTable from "./_generated/tables/browserSessions";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  BrowserHostKindSchema,
  BrowserSessionStatusSchema,
  BrowserStorageModeSchema,
} from "./tables/browserSessions";

export class BrowserSessionForbiddenError extends Schema.TaggedError<
  BrowserSessionForbiddenError,
  { readonly brand: unique symbol }
>()("BrowserSessionForbiddenError", {
  reason: Schema.String,
}) {}

export class InvalidBrowserSessionError extends Schema.TaggedError<
  InvalidBrowserSessionError,
  { readonly brand: unique symbol }
>()("InvalidBrowserSessionError", {
  reason: Schema.String,
}) {}

const BrowserSessionErrorUnion = Schema.Union([
  BrowserSessionForbiddenError,
  InvalidBrowserSessionError,
]);

/**
 * Strictly non-secret public projection returned to authenticated clients.
 * NEVER includes `ciphertextEnc` or `keyVersion`.
 */
export const BrowserSessionPublicSchema = Schema.Struct({
  sessionId: Schema.String,
  accountId: Schema.String,
  origin: Schema.String,
  label: Schema.String,
  status: BrowserSessionStatusSchema,
  storageMode: BrowserStorageModeSchema,
  hostKind: BrowserHostKindSchema,
  grantedOrigins: Schema.Array(Schema.String),
  previewSessionId: Schema.optional(Schema.String),
  cookieCount: Schema.Number,
  lastUsedAtMs: Schema.Number,
  createdAtMs: Schema.Number,
  expiresAtMs: Schema.NullOr(Schema.Number),
  updatedAtMs: Schema.Number,
});
export type BrowserSessionPublic = typeof BrowserSessionPublicSchema.Type;

const UpsertEncryptedFields = {
  sessionId: Schema.String,
  origin: Schema.String,
  label: Schema.String,
  status: BrowserSessionStatusSchema,
  storageMode: BrowserStorageModeSchema,
  hostKind: BrowserHostKindSchema,
  grantedOrigins: Schema.Array(Schema.String),
  previewSessionId: Schema.optional(Schema.String),
  cookieCount: Schema.Number,
  ciphertextEnc: Schema.optional(Schema.String),
  keyVersion: Schema.optional(Schema.String),
  lastUsedAtMs: Schema.optional(Schema.Number),
  createdAtMs: Schema.optional(Schema.Number),
  expiresAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
  nowMs: Schema.optional(Schema.Number),
};

export default GroupSpec.make()
  // ---- Authenticated Public Functions (RequireAccount, ZERO ciphertext exposure) ----
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listByAccount",
      args: () => ({}),
      returns: () => Schema.Array(BrowserSessionPublicSchema),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "getById",
      args: () => ({
        sessionId: Schema.String,
      }),
      returns: () => Schema.NullOr(BrowserSessionPublicSchema),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "touchLastUsed",
      args: () => ({
        sessionId: Schema.String,
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.NullOr(BrowserSessionPublicSchema),
      error: () => BrowserSessionForbiddenError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "revoke",
      args: () => ({
        sessionId: Schema.String,
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Struct({ revoked: Schema.Boolean }),
      error: () => BrowserSessionForbiddenError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "wipeAll",
      args: () => ({}),
      returns: () => Schema.Struct({ wipedCount: Schema.Number }),
    }).middleware(RequireAccount),
  )
  // ---- Strictly Server-Internal Functions (Vault / ConvexAdminClient Only) ----
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listByAccountInternal",
      args: () => ({
        accountId: Schema.String,
      }),
      returns: () => Schema.Array(BrowserSessionPublicSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getByIdInternal",
      args: () => ({
        accountId: Schema.String,
        sessionId: Schema.String,
      }),
      returns: () => Schema.NullOr(browserSessionsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertEncrypted",
      args: () => ({
        accountId: Schema.String,
        ...UpsertEncryptedFields,
      }),
      returns: () => BrowserSessionPublicSchema,
      error: () => BrowserSessionErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "touchLastUsedInternal",
      args: () => ({
        accountId: Schema.String,
        sessionId: Schema.String,
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.NullOr(BrowserSessionPublicSchema),
      error: () => BrowserSessionForbiddenError,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "revokeInternal",
      args: () => ({
        accountId: Schema.String,
        sessionId: Schema.String,
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Struct({ revoked: Schema.Boolean }),
      error: () => BrowserSessionForbiddenError,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "wipeAllInternal",
      args: () => ({
        accountId: Schema.String,
      }),
      returns: () => Schema.Struct({ wipedCount: Schema.Number }),
    }),
  );
