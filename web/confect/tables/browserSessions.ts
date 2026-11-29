import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export const BrowserSessionStatusSchema = Schema.Literals([
  "awaiting_signin",
  "active",
  "revoked",
  "expired",
]);
export type BrowserSessionStatus = typeof BrowserSessionStatusSchema.Type;

export const BrowserStorageModeSchema = Schema.Literals([
  "encrypted_vault",
  "ephemeral",
  "desktop_profile",
]);
export type BrowserStorageMode = typeof BrowserStorageModeSchema.Type;

export const BrowserHostKindSchema = Schema.Literals([
  "cloud_cdp",
  "desktop_host",
]);
export type BrowserHostKind = typeof BrowserHostKindSchema.Type;

/**
 * Authenticated Browser Session Vault table (#50 / ADE-2).
 *
 * Stores non-secret session metadata alongside AES-256-GCM encrypted cookie/storage
 * ciphertext (`ciphertextEnc` + `keyVersion`) whose AAD is bound strictly to
 * `oa-browser-session:v1:${accountId}:${sessionId}:${origin}`.
 *
 * Security invariants:
 *  - Public queries NEVER return `ciphertextEnc` or `keyVersion`.
 *  - Raw passwords are NEVER stored.
 *  - `revoke` / `wipeAll` permanently erase `ciphertextEnc` and `keyVersion`.
 */
export default Table.make(() =>
  Schema.Struct({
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
    ciphertextEnc: Schema.optional(Schema.String),
    keyVersion: Schema.optional(Schema.String),
    lastUsedAtMs: Schema.Number,
    createdAtMs: Schema.Number,
    expiresAtMs: Schema.optional(Schema.Number),
    updatedAtMs: Schema.Number,
  }),
)
  .index("by_sessionId", ["sessionId"])
  .index("by_accountId", ["accountId", "lastUsedAtMs"])
  .index("by_account_sessionId", ["accountId", "sessionId"])
  .index("by_account_origin", ["accountId", "origin"]);
