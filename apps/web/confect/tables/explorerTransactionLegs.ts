import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  ExplorerDisclosureLevelSchema,
  ExplorerLegDirectionSchema,
  ExplorerLegRoleSchema,
  ExplorerLegStatusSchema,
  ExplorerRailSchema,
  ExplorerTxFamilySchema,
  ExplorerTxKindSchema,
} from "../shared/explorerSchemas";

export default Table.make(() =>
  Schema.Struct({
    legId: Schema.String,
    txId: Schema.String,
    legIdx: Schema.Number,
    family: ExplorerTxFamilySchema,
    txKind: ExplorerTxKindSchema,
    rail: ExplorerRailSchema,
    realBitcoinMoved: Schema.Boolean,
    legDisclosureLevel: ExplorerDisclosureLevelSchema,
    isPublicRowVisible: Schema.Boolean,
    direction: ExplorerLegDirectionSchema,
    actorKey: Schema.String,
    counterpartyActorKey: Schema.NullOr(Schema.String),
    pairKey: Schema.NullOr(Schema.String),
    role: ExplorerLegRoleSchema,
    shareBps: Schema.Number,
    amountBand: Schema.NullOr(Schema.String),
    amountSats: Schema.NullOr(Schema.Number),
    amountMsat: Schema.NullOr(Schema.Number),
    amountUsdMicros: Schema.NullOr(Schema.Number),
    status: ExplorerLegStatusSchema,
    workKind: Schema.String,
    artifactKey: Schema.NullOr(Schema.String),
    memo: Schema.NullOr(Schema.String),
    settledAtMs: Schema.Number,
  }),
)
  .index("by_txId_legIdx", ["txId", "legIdx"])
  .index("by_actor_settledAt", ["actorKey", "isPublicRowVisible", "settledAtMs"])
  .index("by_actor_direction_settledAt", ["actorKey", "direction", "isPublicRowVisible", "settledAtMs"])
  .index("by_pair_settledAt", ["pairKey", "isPublicRowVisible", "settledAtMs"])
  .index("by_artifact_settledAt", ["artifactKey", "isPublicRowVisible", "settledAtMs"])
  .index("by_role_settledAt", ["role", "isPublicRowVisible", "settledAtMs"]);
