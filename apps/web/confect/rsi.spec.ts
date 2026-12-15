import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import rsiLoopsTable from "./_generated/tables/rsiLoops";
import rsiPromotionsTable from "./_generated/tables/rsiPromotions";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  RsiBenchmarkContractSchema,
  RsiBudgetPolicySchema,
  RsiConfidentialityTierSchema,
  RsiLeverKindSchema,
  RsiLoopStatusSchema,
  RsiPromotionModeSchema,
  RsiRungIdSchema,
  RsiTargetKindSchema,
} from "./tables/rsiLoops";

export const RsiLoopWithPromotionsPayload = Schema.Struct({
  loop: rsiLoopsTable.Doc,
  promotions: Schema.Array(rsiPromotionsTable.Doc),
});
export type RsiLoopWithPromotionsPayload =
  typeof RsiLoopWithPromotionsPayload.Type;

export const RsiLoopListStatePayload = Schema.Struct({
  loops: Schema.Array(rsiLoopsTable.Doc),
  promotions: Schema.Array(rsiPromotionsTable.Doc),
});
export type RsiLoopListStatePayload = typeof RsiLoopListStatePayload.Type;

export default GroupSpec.make()
  // ---- Authenticated public reactive queries for `ChatInfoSidebar` (#14719) ----
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listRsiLoopsByAccount",
      args: () => ({
        promotionLimit: Schema.optional(Schema.Number),
      }),
      returns: () => RsiLoopListStatePayload,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listRsiLoopsByProject",
      args: () => ({
        projectId: Schema.String,
        promotionLimit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.NullOr(RsiLoopListStatePayload),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "getRsiLoopByIdOrSlug",
      args: () => ({
        loopIdOrSlug: Schema.String,
        projectId: Schema.optional(Schema.String),
        promotionLimit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.NullOr(RsiLoopWithPromotionsPayload),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listRsiPromotionsByLoop",
      args: () => ({
        loopId: Schema.String,
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(rsiPromotionsTable.Doc),
    }).middleware(RequireAccount),
  )
  // ---- Server-internal control-plane mutations & multi-replica hydration queries ----
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertRsiLoop",
      args: () => ({
        loopId: Schema.String,
        projectId: Schema.String,
        teamId: Schema.NullOr(Schema.String),
        ownerAccountId: Schema.String,
        slug: Schema.String,
        systemTag: Schema.String,
        title: Schema.String,
        goalStatement: Schema.String,
        targetKind: RsiTargetKindSchema,
        allowedLevers: Schema.Array(RsiLeverKindSchema),
        promotionMode: RsiPromotionModeSchema,
        confidentialityTier: RsiConfidentialityTierSchema,
        benchmark: RsiBenchmarkContractSchema,
        budget: RsiBudgetPolicySchema,
        baselineScoreBps: Schema.NullOr(Schema.Number),
        championScoreBps: Schema.NullOr(Schema.Number),
        championArtifactRef: Schema.NullOr(Schema.String),
        status: RsiLoopStatusSchema,
        periodSpendUsdMicros: Schema.Number,
        totalPromotions: Schema.Number,
        totalExperiments: Schema.Number,
        highGapStreak: Schema.Number,
        activeExperimentId: Schema.NullOr(Schema.String),
        activeRung: Schema.NullOr(RsiRungIdSchema),
        revision: Schema.Number,
        createdAtMs: Schema.Number,
        updatedAtMs: Schema.Number,
      }),
      returns: () => rsiLoopsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "recordRsiPromotion",
      args: () => ({
        promotionId: Schema.String,
        loopId: Schema.String,
        experimentId: Schema.String,
        lever: RsiLeverKindSchema,
        baselineScoreBps: Schema.Number,
        previousChampionBps: Schema.Number,
        newChampionBps: Schema.Number,
        confirmDeltaBps: Schema.Number,
        pMcNemar: Schema.Number,
        spentUsdMicros: Schema.Number,
        marginalRoiMicrosPerBps: Schema.NullOr(Schema.Number),
        artifactRef: Schema.NullOr(Schema.String),
        createdAtMs: Schema.Number,
      }),
      returns: () => rsiPromotionsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getRsiLoopInternal",
      args: () => ({
        loopIdOrSlug: Schema.String,
        ownerAccountId: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String),
        promotionLimit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.NullOr(RsiLoopWithPromotionsPayload),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listRsiLoopsInternal",
      args: () => ({
        ownerAccountId: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String),
        promotionLimit: Schema.optional(Schema.Number),
      }),
      returns: () => RsiLoopListStatePayload,
    }),
  );
