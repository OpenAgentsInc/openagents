import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { ResourceOwnerScopeSchema } from "../shared/protocolPrimitives";

/**
 * Scoped disclosure and history-observer policies (`dpol_`,
 * `openagents.policy.v1.DisclosurePolicy` + `openagents.session.v1.HistoryObserverGrant`).
 */
export default Table.make(() =>
  Schema.Struct({
    policyId: Schema.String,
    scope: ResourceOwnerScopeSchema,
    scopeId: Schema.String,
    issuerAccountId: Schema.String,
    revision: Schema.Number,
    rulesJson: Schema.String,
    observerGrantsJson: Schema.String,
    requireSignoffForExternal: Schema.Boolean,
    updatedMs: Schema.Number,
  }),
)
  .index("by_policyId", ["policyId"])
  .index("by_scope", ["scope", "scopeId"]);
