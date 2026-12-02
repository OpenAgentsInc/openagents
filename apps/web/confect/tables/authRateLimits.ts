import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Strictly server-internal table persisting per-email OTP rate-limit counters
 * across serverless instances and cold starts (#14215).
 *
 * Keys are hashed (`magic-start:<sha256(email)>`, `magic-verify-10m:<sha256(email)>`,
 * `magic-verify-fail:<sha256(email)>`) so raw email addresses are never stored.
 */
export default Table.make(() =>
  Schema.Struct({
    bucketKey: Schema.String,
    count: Schema.Number,
    windowStartMs: Schema.Number,
    windowMs: Schema.Number,
    updatedAtMs: Schema.Number,
  }),
)
  .index("by_bucketKey", ["bucketKey"])
  .index("by_updatedAt", ["updatedAtMs"]);
