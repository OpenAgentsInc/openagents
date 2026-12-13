import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    shardId: Schema.String,
    schema: Schema.String,
    leaseId: Schema.String,
    parentModelMerkleRoot: Schema.String,
    piecesRoot: Schema.String,
    btmh: Schema.String,
    shardSha256: Schema.String,
    byteLength: Schema.Number,
    blockCount: Schema.Number,
    gcsUri: Schema.String,
    stagedRemoteUri: Schema.NullOr(Schema.String),
    localShardPath: Schema.NullOr(Schema.String),
    localManifestPath: Schema.NullOr(Schema.String),
    admittedRows: Schema.Number,
    groupSize: Schema.Number,
    nPass: Schema.Number,
    bestPositiveRolloutId: Schema.String,
    supervisedTokens: Schema.Number,
    maskedEnvTokens: Schema.Number,
    decontamSuitesChecked: Schema.Array(Schema.String),
    workerDeviceId: Schema.String,
    validatorDeviceId: Schema.String,
    createdAtMs: Schema.Number,
    readyForDilocoOO16: Schema.Boolean,
  }),
)
  .index("by_shardId", ["shardId"])
  .index("by_createdAtMs", ["createdAtMs"]);
