import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  CapabilityEffectsDocSchema,
  CapabilityImplKindSchema,
  CapabilityLifecycleStatusSchema,
  CapabilityProfileSchema,
  CapabilityTransportSchema,
  CapabilityWriteApprovalPolicySchema,
  ResourceOwnerScopeSchema,
} from "../shared/protocolPrimitives";

/**
 * Portable capability definitions (`cap_`, `openagents.capability.v1.Definition`)
 * governing test-time capabilities, role-scoped operational MCP views/actions,
 * and cross-teammate ACP agent delegation.
 */
export default Table.make(() =>
  Schema.Struct({
    capabilityId: Schema.String,
    ownerScope: ResourceOwnerScopeSchema,
    ownerId: Schema.String,
    projectId: Schema.optional(Schema.String),
    teamId: Schema.optional(Schema.String),
    name: Schema.String,
    version: Schema.String,
    revision: Schema.Number,
    profile: CapabilityProfileSchema,
    transport: CapabilityTransportSchema,
    endpoint: Schema.optional(Schema.String),
    connectionId: Schema.optional(Schema.String),
    vaultId: Schema.optional(Schema.String),
    summary: Schema.String,
    inputSchemaJson: Schema.String,
    outputSchemaJson: Schema.optional(Schema.String),
    declaredEffects: CapabilityEffectsDocSchema,
    redactedFields: Schema.Array(Schema.String),
    writeApprovalPolicy: CapabilityWriteApprovalPolicySchema,
    implementationKind: CapabilityImplKindSchema,
    implementationSource: Schema.String,
    evalCasesJson: Schema.optional(Schema.String),
    status: CapabilityLifecycleStatusSchema,
    activeGrantId: Schema.optional(Schema.String),
    createdByAccountId: Schema.String,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_capabilityId", ["capabilityId"])
  .index("by_owner", ["ownerScope", "ownerId", "updatedMs"])
  .index("by_project", ["projectId", "updatedMs"])
  .index("by_team", ["teamId", "updatedMs"])
  .index("by_status", ["status", "updatedMs"]);
