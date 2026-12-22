import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  ExplorerDisclosureLevelSchema,
  ExplorerPrimaryUnitSchema,
  ExplorerRailSchema,
  ExplorerTxFamilySchema,
  ExplorerTxKindSchema,
  ExplorerTxStatusSchema,
  ExplorerVerificationTierSchema,
} from "../shared/explorerSchemas";

export default Table.make(() =>
  Schema.Struct({
    txId: Schema.String,
    settlementAnchorKey: Schema.String,
    parentTxId: Schema.NullOr(Schema.String),
    family: ExplorerTxFamilySchema,
    txKind: ExplorerTxKindSchema,
    status: ExplorerTxStatusSchema,
    rail: ExplorerRailSchema,
    primaryUnit: ExplorerPrimaryUnitSchema,
    realBitcoinMoved: Schema.Boolean,
    verificationTier: ExplorerVerificationTierSchema,
    disclosureLevel: ExplorerDisclosureLevelSchema,
    isPublicRowVisible: Schema.Boolean,
    primaryPayerActorKey: Schema.String,
    primaryPayeeActorKey: Schema.String,
    legCount: Schema.Number,
    primaryArtifactKey: Schema.NullOr(Schema.String),
    artifactLabel: Schema.NullOr(Schema.String),
    workKind: Schema.String,
    summary: Schema.String,
    amountBand: Schema.NullOr(Schema.String),
    grossSats: Schema.NullOr(Schema.Number),
    grossMsat: Schema.NullOr(Schema.Number),
    feeSats: Schema.NullOr(Schema.Number),
    grossUsdMicros: Schema.NullOr(Schema.Number),
    conservationVerified: Schema.Boolean,
    conservationJson: Schema.NullOr(Schema.String),
    workMetricsJson: Schema.NullOr(Schema.String),
    proofsJson: Schema.String,
    ingestionSources: Schema.Array(Schema.String),
    createdAtMs: Schema.Number,
    settledAtMs: Schema.Number,
    updatedAtMs: Schema.Number,
  }),
)
  .index("by_txId", ["txId"])
  .index("by_settlementAnchorKey", ["settlementAnchorKey"])
  .index("by_public_settledAt", ["isPublicRowVisible", "settledAtMs"])
  .index("by_family_settledAt", ["isPublicRowVisible", "family", "settledAtMs"])
  .index("by_txKind_settledAt", ["isPublicRowVisible", "txKind", "settledAtMs"])
  .index("by_rail_settledAt", ["isPublicRowVisible", "rail", "settledAtMs"])
  .index("by_artifact_settledAt", ["primaryArtifactKey", "isPublicRowVisible", "settledAtMs"])
  .index("by_parentTxId", ["parentTxId", "settledAtMs"]);
