import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { ExplorerActorKindSchema } from "../shared/explorerSchemas";

export default Table.make(() =>
  Schema.Struct({
    actorKey: Schema.String,
    actorKind: ExplorerActorKindSchema,
    displayName: Schema.String,
    slug: Schema.NullOr(Schema.String),
    npub: Schema.NullOr(Schema.String),
    pubkeyHex: Schema.NullOr(Schema.String),
    taprootAddress: Schema.NullOr(Schema.String),
    sparkAddressHash: Schema.NullOr(Schema.String),
    sparkAddressPrefix: Schema.NullOr(Schema.String),
    accountId: Schema.NullOr(Schema.String),
    linkedGithubHandle: Schema.NullOr(Schema.String),
    treasuryBalanceSats: Schema.NullOr(Schema.Number),
    latestKind38004EventId: Schema.NullOr(Schema.String),
    totalSentSats: Schema.Number,
    totalReceivedSats: Schema.Number,
    totalEarnedSats: Schema.Number,
    totalSpentUsdMicros: Schema.Number,
    totalEarnedUsdMicros: Schema.Number,
    txCount: Schema.Number,
    authoredArtifactsJson: Schema.NullOr(Schema.String),
    lastActiveMs: Schema.Number,
    updatedAtMs: Schema.Number,
  }),
)
  .index("by_actorKey", ["actorKey"])
  .index("by_npub", ["npub"])
  .index("by_pubkeyHex", ["pubkeyHex"])
  .index("by_slug", ["slug"])
  .index("by_taprootAddress", ["taprootAddress"])
  .index("by_sparkAddressHash", ["sparkAddressHash"])
  .index("by_accountId", ["accountId"])
  .index("by_actorKind_lastActiveMs", ["actorKind", "lastActiveMs"]);
