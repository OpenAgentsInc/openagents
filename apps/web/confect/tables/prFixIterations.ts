import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Strictly server-internal table tracking consecutive automated CI-fix /
 * review-fix attempts per `(repoSlug, prNumber)` so autonomous loops enforce
 * the 3-round circuit breaker across Vercel cold starts and concurrent lambdas.
 */
export default Table.make(() =>
  Schema.Struct({
    repoSlug: Schema.String,
    prNumber: Schema.Number,
    iterations: Schema.Number,
    projectId: Schema.optional(Schema.String),
    lastReason: Schema.optional(Schema.String),
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_repo_pr", ["repoSlug", "prNumber"])
  .index("by_updated", ["updatedMs"]);
