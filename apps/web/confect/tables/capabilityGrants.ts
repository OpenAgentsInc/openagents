import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  CapabilityEffectsDocSchema,
  GrantPrincipalKindSchema,
  GrantPurposeSchema,
  ResourceOwnerScopeSchema,
} from "../shared/protocolPrimitives";

/**
 * Separated authority grants (`grnt_`, `openagents.grant.v1` / `NIP-CAP`)
 * binding principals (`account | team_role | agent | runtime`) to bounded effects.
 */
export default Table.make(() =>
  Schema.Struct({
    grantId: Schema.String,
    issuerAccountId: Schema.String,
    scope: ResourceOwnerScopeSchema,
    scopeId: Schema.String,
    principalKind: GrantPrincipalKindSchema,
    principalId: Schema.String,
    capabilityId: Schema.String,
    capabilityRevision: Schema.optional(Schema.Number),
    purpose: GrantPurposeSchema,
    effects: CapabilityEffectsDocSchema,
    basisEvalRunId: Schema.optional(Schema.String),
    expiresAtMs: Schema.Number,
    revokedAtMs: Schema.optional(Schema.Number),
    createdMs: Schema.Number,
  }),
)
  .index("by_grantId", ["grantId"])
  .index("by_scope_principal", ["scope", "scopeId", "principalKind", "principalId"])
  .index("by_capability", ["capabilityId", "createdMs"])
  .index("by_issuer", ["issuerAccountId", "createdMs"]);
