import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export const TassadarSandboxPolicyRowSchema = Schema.Struct({
  networkIsolated: Schema.Boolean,
  readonlyRootfs: Schema.Boolean,
  pidsLimit: Schema.Number,
  memoryMb: Schema.Number,
  timeoutS: Schema.Number,
  cpuMillicores: Schema.Number,
  secretsMounted: Schema.Boolean,
});

export default Table.make(() =>
  Schema.Struct({
    leaseId: Schema.String,
    diversityKey: Schema.String,
    workerAccountId: Schema.String,
    workerDeviceId: Schema.String,
    workerPubkey: Schema.String,
    parentModelMerkleRoot: Schema.String,
    groupSize: Schema.Number,
    oracleKind: Schema.String,
    programHash: Schema.String,
    promptHash: Schema.String,
    promptId: Schema.String,
    sandboxPolicy: TassadarSandboxPolicyRowSchema,
    issuedAtMs: Schema.Number,
    expiresAtMs: Schema.Number,
    consumed: Schema.Boolean,
    updatedAtMs: Schema.Number,
  }),
)
  .index("by_leaseId", ["leaseId"])
  .index("by_diversityKey", ["diversityKey"])
  .index("by_workerAccountId", ["workerAccountId"]);
