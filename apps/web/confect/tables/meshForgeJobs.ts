import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Persisted Model Mesh Forge jobs (`surgical_lora` | `jsonl_finetune`, #14625).
 *
 * Tracks account-owned Behavioral Surgery & JSONL fine-tune jobs, stage event rails,
 * and verified adapter SHA-256 hashes.
 */
export default Table.make(() =>
  Schema.Struct({
    jobId: Schema.String,
    accountId: Schema.String,
    name: Schema.String,
    baseModel: Schema.String,
    mode: Schema.Literals(["surgical_lora", "jsonl_finetune"]),
    status: Schema.Literals(["queued", "running", "done", "failed"]),
    trainedTokens: Schema.Number,
    epochs: Schema.Number,
    manifestName: Schema.NullOr(Schema.String),
    adapterSha256: Schema.NullOr(Schema.String),
    surgeryJobId: Schema.NullOr(Schema.String),
    events: Schema.Array(
      Schema.Struct({
        atMs: Schema.Number,
        stage: Schema.String,
        summary: Schema.String,
        state: Schema.Literals(["done", "running", "failed", "pending"]),
      }),
    ),
    createdAtMs: Schema.Number,
    updatedAtMs: Schema.Number,
  }),
)
  .index("by_accountId", ["accountId"])
  .index("by_jobId", ["jobId"]);
