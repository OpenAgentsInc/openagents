import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import rsiSpec from "./rsi.spec";

const clampLimit = (raw: number | undefined, fallback = 50, max = 250): number =>
  typeof raw === "number" && Number.isFinite(raw) && raw > 0
    ? Math.min(max, Math.floor(raw))
    : fallback;

const nonNegInt = (n: number): number =>
  Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;

const isTeamMember = (accountId: string, teamId: string) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const member = yield* reader
      .table("teamMembers")
      .index("by_team_account", (q) =>
        q.eq("teamId", teamId).eq("accountId", accountId),
      )
      .first()
      .pipe(Effect.orDie);
    return Option.isSome(member);
  });

const isProjectReadableByAccount = (accountId: string, projectId: string) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const project = yield* reader
      .table("projects")
      .index("by_projectId", (q) => q.eq("projectId", projectId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(project)) return false;
    const doc = project.value;
    if (doc.teamId !== undefined && doc.teamId.length > 0) {
      return yield* isTeamMember(accountId, doc.teamId);
    }
    return doc.accountId === accountId;
  });

const isLoopReadableByAccount = (
  accountId: string,
  loop: {
    readonly ownerAccountId: string;
    readonly teamId: string | null;
    readonly projectId: string;
  },
) =>
  Effect.gen(function* () {
    if (loop.ownerAccountId === accountId) return true;
    if (loop.teamId !== null && loop.teamId.length > 0) {
      if (yield* isTeamMember(accountId, loop.teamId)) return true;
    }
    if (loop.projectId.length > 0 && loop.projectId !== "proj_default") {
      return yield* isProjectReadableByAccount(accountId, loop.projectId);
    }
    return false;
  });

const collectPromotionsForLoops = (
  loopIds: ReadonlyArray<string>,
  perLoopLimit: number,
) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const all = [];
    for (const lid of loopIds) {
      const rows = yield* reader
        .table("rsiPromotions")
        .index("by_loop_created", (q) => q.eq("loopId", lid), "desc")
        .take(perLoopLimit)
        .pipe(Effect.orDie);
      all.push(...rows);
    }
    all.sort((a, b) => b.createdAtMs - a.createdAtMs);
    return all;
  });

const findLoopByKeyInTx = (params: {
  readonly loopIdOrSlug: string;
  readonly ownerAccountId?: string | undefined;
  readonly projectId?: string | undefined;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const clean = params.loopIdOrSlug.trim();
    if (clean.length === 0) return null;

    const byId = yield* reader
      .table("rsiLoops")
      .index("by_loopId", (q) => q.eq("loopId", clean))
      .first()
      .pipe(Effect.orDie);
    if (Option.isSome(byId)) return byId.value;

    const byTag = yield* reader
      .table("rsiLoops")
      .index("by_systemTag", (q) => q.eq("systemTag", clean))
      .first()
      .pipe(Effect.orDie);
    if (Option.isSome(byTag)) return byTag.value;

    const tagCandidate = clean.startsWith("rsi:") ? clean : `rsi:${clean}`;
    const byDerivedTag = yield* reader
      .table("rsiLoops")
      .index("by_systemTag", (q) => q.eq("systemTag", tagCandidate))
      .first()
      .pipe(Effect.orDie);
    if (Option.isSome(byDerivedTag)) return byDerivedTag.value;

    if (params.projectId !== undefined && params.projectId.trim().length > 0) {
      const projLoops = yield* reader
        .table("rsiLoops")
        .index("by_project_status", (q) => q.eq("projectId", params.projectId!.trim()))
        .collect()
        .pipe(Effect.orDie);
      const match = projLoops.find((l) => l.slug === clean || l.loopId === clean);
      if (match) return match;
    }

    if (params.ownerAccountId !== undefined && params.ownerAccountId.trim().length > 0) {
      const acctLoops = yield* reader
        .table("rsiLoops")
        .index("by_account_status", (q) =>
          q.eq("ownerAccountId", params.ownerAccountId!.trim()),
        )
        .collect()
        .pipe(Effect.orDie);
      const match = acctLoops.find((l) => l.slug === clean || l.loopId === clean);
      if (match) return match;
    }

    return null;
  });

const listRsiLoopsByAccount = FunctionImpl.make(
  schema,
  rsiSpec,
  "listRsiLoopsByAccount",
  ({ promotionLimit }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const loops = yield* reader
        .table("rsiLoops")
        .index("by_account_status", (q) => q.eq("ownerAccountId", account.accountId))
        .collect()
        .pipe(Effect.orDie);
      const sorted = [...loops].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      const promotions = yield* collectPromotionsForLoops(
        sorted.map((l) => l.loopId),
        clampLimit(promotionLimit, 20, 100),
      );
      return { loops: sorted, promotions };
    }),
);

const listRsiLoopsByProject = FunctionImpl.make(
  schema,
  rsiSpec,
  "listRsiLoopsByProject",
  ({ projectId, promotionLimit }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const allowed = yield* isProjectReadableByAccount(
        account.accountId,
        projectId,
      );
      if (!allowed) return null;

      const reader = yield* DatabaseReader;
      const loops = yield* reader
        .table("rsiLoops")
        .index("by_project_status", (q) => q.eq("projectId", projectId))
        .collect()
        .pipe(Effect.orDie);
      const sorted = [...loops].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      const promotions = yield* collectPromotionsForLoops(
        sorted.map((l) => l.loopId),
        clampLimit(promotionLimit, 20, 100),
      );
      return { loops: sorted, promotions };
    }),
);

const getRsiLoopByIdOrSlug = FunctionImpl.make(
  schema,
  rsiSpec,
  "getRsiLoopByIdOrSlug",
  ({ loopIdOrSlug, projectId, promotionLimit }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const found = yield* findLoopByKeyInTx({
        loopIdOrSlug,
        ownerAccountId: account.accountId,
        projectId,
      });
      if (!found) return null;
      const allowed = yield* isLoopReadableByAccount(account.accountId, found);
      if (!allowed) return null;

      const promotions = yield* collectPromotionsForLoops(
        [found.loopId],
        clampLimit(promotionLimit, 50, 200),
      );
      return { loop: found, promotions };
    }),
);

const listRsiPromotionsByLoop = FunctionImpl.make(
  schema,
  rsiSpec,
  "listRsiPromotionsByLoop",
  ({ limit, loopId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const found = yield* findLoopByKeyInTx({
        loopIdOrSlug: loopId,
        ownerAccountId: account.accountId,
      });
      if (!found) return [];
      const allowed = yield* isLoopReadableByAccount(account.accountId, found);
      if (!allowed) return [];
      return yield* collectPromotionsForLoops(
        [found.loopId],
        clampLimit(limit, 50, 200),
      );
    }),
);

const upsertRsiLoop = FunctionImpl.make(
  schema,
  rsiSpec,
  "upsertRsiLoop",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const normalizedBudget = {
        systemTag: args.budget.systemTag,
        monthlyCapUsdMicros: nonNegInt(args.budget.monthlyCapUsdMicros),
        minAccountFloorUsdMicros: nonNegInt(args.budget.minAccountFloorUsdMicros),
        maxExperimentUsdMicros: nonNegInt(args.budget.maxExperimentUsdMicros),
        maxConsecutiveFailures: Math.max(1, nonNegInt(args.budget.maxConsecutiveFailures)),
      };

      const existing = yield* reader
        .table("rsiLoops")
        .index("by_loopId", (q) => q.eq("loopId", args.loopId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        yield* writer
          .table("rsiLoops")
          .patch(existing.value._id, {
            projectId: args.projectId,
            teamId: args.teamId,
            ownerAccountId: args.ownerAccountId,
            slug: args.slug,
            systemTag: args.systemTag,
            title: args.title,
            goalStatement: args.goalStatement,
            targetKind: args.targetKind,
            allowedLevers: [...args.allowedLevers],
            promotionMode: args.promotionMode,
            confidentialityTier: args.confidentialityTier,
            benchmark: {
              ...args.benchmark,
              forbiddenPathGlobs: [...args.benchmark.forbiddenPathGlobs],
            },
            budget: normalizedBudget,
            baselineScoreBps: args.baselineScoreBps,
            championScoreBps: args.championScoreBps,
            championArtifactRef: args.championArtifactRef,
            status: args.status,
            periodSpendUsdMicros: nonNegInt(args.periodSpendUsdMicros),
            totalPromotions: nonNegInt(args.totalPromotions),
            totalExperiments: nonNegInt(args.totalExperiments),
            highGapStreak: nonNegInt(args.highGapStreak),
            activeExperimentId: args.activeExperimentId,
            activeRung: args.activeRung,
            revision: Math.max(existing.value.revision, nonNegInt(args.revision)),
            updatedAtMs: Math.max(existing.value.updatedAtMs, nonNegInt(args.updatedAtMs)),
          })
          .pipe(Effect.orDie);
        return yield* reader
          .table("rsiLoops")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("rsiLoops")
        .insert({
          loopId: args.loopId,
          projectId: args.projectId,
          teamId: args.teamId,
          ownerAccountId: args.ownerAccountId,
          slug: args.slug,
          systemTag: args.systemTag,
          title: args.title,
          goalStatement: args.goalStatement,
          targetKind: args.targetKind,
          allowedLevers: [...args.allowedLevers],
          promotionMode: args.promotionMode,
          confidentialityTier: args.confidentialityTier,
          benchmark: {
            ...args.benchmark,
            forbiddenPathGlobs: [...args.benchmark.forbiddenPathGlobs],
          },
          budget: normalizedBudget,
          baselineScoreBps: args.baselineScoreBps,
          championScoreBps: args.championScoreBps,
          championArtifactRef: args.championArtifactRef,
          status: args.status,
          periodSpendUsdMicros: nonNegInt(args.periodSpendUsdMicros),
          totalPromotions: nonNegInt(args.totalPromotions),
          totalExperiments: nonNegInt(args.totalExperiments),
          highGapStreak: nonNegInt(args.highGapStreak),
          activeExperimentId: args.activeExperimentId,
          activeRung: args.activeRung,
          revision: nonNegInt(args.revision),
          createdAtMs: nonNegInt(args.createdAtMs),
          updatedAtMs: nonNegInt(args.updatedAtMs),
        })
        .pipe(Effect.orDie);

      return yield* reader.table("rsiLoops").get(id).pipe(Effect.orDie);
    }),
);

const recordRsiPromotion = FunctionImpl.make(
  schema,
  rsiSpec,
  "recordRsiPromotion",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* reader
        .table("rsiPromotions")
        .index("by_promotionId", (q) => q.eq("promotionId", args.promotionId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(existing)) {
        return existing.value;
      }

      const id = yield* writer
        .table("rsiPromotions")
        .insert({
          promotionId: args.promotionId,
          loopId: args.loopId,
          experimentId: args.experimentId,
          lever: args.lever,
          baselineScoreBps: Math.trunc(args.baselineScoreBps),
          previousChampionBps: Math.trunc(args.previousChampionBps),
          newChampionBps: Math.trunc(args.newChampionBps),
          confirmDeltaBps: Math.trunc(args.confirmDeltaBps),
          pMcNemar: args.pMcNemar,
          spentUsdMicros: nonNegInt(args.spentUsdMicros),
          marginalRoiMicrosPerBps:
            args.marginalRoiMicrosPerBps !== null
              ? Math.trunc(args.marginalRoiMicrosPerBps)
              : null,
          artifactRef: args.artifactRef,
          createdAtMs: nonNegInt(args.createdAtMs),
        })
        .pipe(Effect.orDie);

      return yield* reader.table("rsiPromotions").get(id).pipe(Effect.orDie);
    }),
);

const getRsiLoopInternal = FunctionImpl.make(
  schema,
  rsiSpec,
  "getRsiLoopInternal",
  ({ loopIdOrSlug, ownerAccountId, projectId, promotionLimit }) =>
    Effect.gen(function* () {
      const found = yield* findLoopByKeyInTx({
        loopIdOrSlug,
        ownerAccountId,
        projectId,
      });
      if (!found) return null;
      const promotions = yield* collectPromotionsForLoops(
        [found.loopId],
        clampLimit(promotionLimit, 50, 200),
      );
      return { loop: found, promotions };
    }),
);

const listRsiLoopsInternal = FunctionImpl.make(
  schema,
  rsiSpec,
  "listRsiLoopsInternal",
  ({ ownerAccountId, projectId, promotionLimit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const loops =
        projectId !== undefined && projectId.trim().length > 0
          ? yield* reader
              .table("rsiLoops")
              .index("by_project_status", (q) => q.eq("projectId", projectId.trim()))
              .collect()
              .pipe(Effect.orDie)
          : ownerAccountId !== undefined && ownerAccountId.trim().length > 0
            ? yield* reader
                .table("rsiLoops")
                .index("by_account_status", (q) =>
                  q.eq("ownerAccountId", ownerAccountId.trim()),
                )
                .collect()
                .pipe(Effect.orDie)
            : [];
      const sorted = [...loops].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      const promotions = yield* collectPromotionsForLoops(
        sorted.map((l) => l.loopId),
        clampLimit(promotionLimit, 30, 150),
      );
      return { loops: sorted, promotions };
    }),
);

export default GroupImpl.make(schema, rsiSpec).pipe(
  Layer.provide(RequireAccount),
  Layer.provide(listRsiLoopsByAccount),
  Layer.provide(listRsiLoopsByProject),
  Layer.provide(getRsiLoopByIdOrSlug),
  Layer.provide(listRsiPromotionsByLoop),
  Layer.provide(upsertRsiLoop),
  Layer.provide(recordRsiPromotion),
  Layer.provide(getRsiLoopInternal),
  Layer.provide(listRsiLoopsInternal),
  GroupImpl.finalize,
);
