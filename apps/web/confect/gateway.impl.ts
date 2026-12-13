import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import gatewaySpec from "./gateway.spec";

const recordUsageReceiptInternal = FunctionImpl.make(
  schema,
  gatewaySpec,
  "recordUsageReceiptInternal",
  (args) =>
    Effect.gen(function* () {
      const writer = yield* DatabaseWriter;
      yield* writer
        .table("gatewayUsageReceipts")
        .insert({
          requestId: args.requestId,
          accountId: args.accountId,
          teamId: args.teamId,
          apiKeyId: args.apiKeyId,
          apiKeyLabel: args.apiKeyLabel,
          model: args.model,
          endpoint: args.endpoint,
          status: args.status,
          promptTokens: args.promptTokens,
          completionTokens: args.completionTokens,
          cacheReadInputTokens: args.cacheReadInputTokens,
          cacheWriteInputTokens: args.cacheWriteInputTokens,
          cacheReported: args.cacheReported,
          billedCostUsdMicros: args.billedCostUsdMicros,
          listCostUsdMicros: args.listCostUsdMicros,
          savedUsdMicros: args.savedUsdMicros,
          plane: args.plane,
          atLevel: args.atLevel,
          modelMerkleRoot: args.modelMerkleRoot,
          totalLatencyMs: args.totalLatencyMs,
          timeToFirstTokenMs: args.timeToFirstTokenMs,
          routingOverheadMs: args.routingOverheadMs,
          experimentSlug: args.experimentSlug,
          experimentVariant: args.experimentVariant,
          taskBudgetId: args.taskBudgetId,
          sellerAccountId: args.sellerAccountId,
          createdAtMs: args.createdAtMs,
          completedAtMs: args.completedAtMs,
        })
        .pipe(Effect.orDie);

      if (
        args.status === "settled" &&
        args.plane === 3 &&
        args.sellerAccountId !== null &&
        args.sellerAccountId.length > 0 &&
        args.billedCostUsdMicros > 0
      ) {
        const sellerMicros = Math.floor((args.billedCostUsdMicros * 80) / 100);
        yield* writer
          .table("pylonSellerEarnings")
          .insert({
            earningId: args.earningId ?? `earn_${args.requestId}`,
            sellerAccountId: args.sellerAccountId,
            requestId: args.requestId,
            model: args.model,
            modelMerkleRoot: args.modelMerkleRoot,
            tokensServed: args.promptTokens + args.completionTokens,
            earnedUsdMicros: sellerMicros,
            settledAtMs: args.completedAtMs,
          })
          .pipe(Effect.orDie);
      }

      return { ok: true };
    }),
);

const listUsageReceiptsByAccountInternal = FunctionImpl.make(
  schema,
  gatewaySpec,
  "listUsageReceiptsByAccountInternal",
  ({ accountId, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const take = Math.min(2000, Math.max(1, Math.trunc(limit ?? 500)));
      return yield* reader
        .table("gatewayUsageReceipts")
        .index("by_accountId_createdAt", (q) => q.eq("accountId", accountId), "desc")
        .take(take)
        .pipe(Effect.orDie);
    }),
);

const getAutoRechargeInternal = FunctionImpl.make(
  schema,
  gatewaySpec,
  "getAutoRechargeInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("gatewayAutoRecharge")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const upsertAutoRechargeInternal = FunctionImpl.make(
  schema,
  gatewaySpec,
  "upsertAutoRechargeInternal",
  ({ accountId, enabled, thresholdUsdMicros, rechargeAmountUsdMicros, updatedAtMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("gatewayAutoRecharge")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        yield* writer
          .table("gatewayAutoRecharge")
          .patch(existing.value._id, {
            enabled,
            thresholdUsdMicros,
            rechargeAmountUsdMicros,
            updatedAtMs,
          })
          .pipe(Effect.orDie);
        const updated = yield* reader
          .table("gatewayAutoRecharge")
          .get(existing.value._id)
          .pipe(Effect.orDie);
        return updated;
      }

      const id = yield* writer
        .table("gatewayAutoRecharge")
        .insert({
          accountId,
          enabled,
          thresholdUsdMicros,
          rechargeAmountUsdMicros,
          updatedAtMs,
        })
        .pipe(Effect.orDie);
      const inserted = yield* reader
        .table("gatewayAutoRecharge")
        .get(id)
        .pipe(Effect.orDie);
      return inserted;
    }),
);

const createTaskBudgetInternal = FunctionImpl.make(
  schema,
  gatewaySpec,
  "createTaskBudgetInternal",
  ({ budgetId, accountId, keyId, label, capUsdMicros, createdAtMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const id = yield* writer
        .table("gatewayTaskBudgets")
        .insert({
          budgetId,
          accountId,
          keyId,
          label,
          capUsdMicros,
          spentUsdMicros: 0,
          reservedUsdMicros: 0,
          status: "open",
          createdAtMs,
          updatedAtMs: createdAtMs,
          closedAtMs: null,
        })
        .pipe(Effect.orDie);
      const doc = yield* reader
        .table("gatewayTaskBudgets")
        .get(id)
        .pipe(Effect.orDie);
      return doc;
    }),
);

const listTaskBudgetsInternal = FunctionImpl.make(
  schema,
  gatewaySpec,
  "listTaskBudgetsInternal",
  ({ accountId, keyId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const rows =
        keyId !== undefined
          ? yield* reader
              .table("gatewayTaskBudgets")
              .index("by_accountId_keyId", (q) =>
                q.eq("accountId", accountId).eq("keyId", keyId),
              )
              .collect()
              .pipe(Effect.orDie)
          : yield* reader
              .table("gatewayTaskBudgets")
              .index("by_accountId", (q) => q.eq("accountId", accountId))
              .collect()
              .pipe(Effect.orDie);
      return [...rows].sort((a, b) => b.createdAtMs - a.createdAtMs);
    }),
);

const getTaskBudgetInternal = FunctionImpl.make(
  schema,
  gatewaySpec,
  "getTaskBudgetInternal",
  ({ budgetId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("gatewayTaskBudgets")
        .index("by_budgetId", (q) => q.eq("budgetId", budgetId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const patchTaskBudgetInternal = FunctionImpl.make(
  schema,
  gatewaySpec,
  "patchTaskBudgetInternal",
  ({ accountId, keyId, budgetId, label, capUsdMicros, updatedAtMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const found = yield* reader
        .table("gatewayTaskBudgets")
        .index("by_budgetId", (q) => q.eq("budgetId", budgetId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(found)) {
        return { ok: false, code: "task_budget_not_found", budget: null };
      }
      const doc = found.value;
      if (doc.accountId !== accountId || (keyId !== "self" && doc.keyId !== keyId)) {
        return { ok: false, code: "task_budget_not_found", budget: null };
      }
      if (doc.status === "closed") {
        return { ok: false, code: "task_budget_closed", budget: null };
      }
      yield* writer
        .table("gatewayTaskBudgets")
        .patch(doc._id, {
          ...(label !== undefined ? { label } : {}),
          ...(capUsdMicros !== undefined ? { capUsdMicros } : {}),
          updatedAtMs,
        })
        .pipe(Effect.orDie);
      const updated = yield* reader
        .table("gatewayTaskBudgets")
        .get(doc._id)
        .pipe(Effect.orDie);
      return { ok: true, budget: updated };
    }),
);

const closeTaskBudgetInternal = FunctionImpl.make(
  schema,
  gatewaySpec,
  "closeTaskBudgetInternal",
  ({ accountId, keyId, budgetId, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const found = yield* reader
        .table("gatewayTaskBudgets")
        .index("by_budgetId", (q) => q.eq("budgetId", budgetId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(found)) {
        return { ok: false, code: "task_budget_not_found", budget: null };
      }
      const doc = found.value;
      if (doc.accountId !== accountId || (keyId !== "self" && doc.keyId !== keyId)) {
        return { ok: false, code: "task_budget_not_found", budget: null };
      }
      yield* writer
        .table("gatewayTaskBudgets")
        .patch(doc._id, {
          status: "closed",
          closedAtMs: doc.closedAtMs ?? nowMs,
          updatedAtMs: nowMs,
        })
        .pipe(Effect.orDie);
      const updated = yield* reader
        .table("gatewayTaskBudgets")
        .get(doc._id)
        .pipe(Effect.orDie);
      return { ok: true, budget: updated };
    }),
);

const holdTaskBudgetInternal = FunctionImpl.make(
  schema,
  gatewaySpec,
  "holdTaskBudgetInternal",
  ({ accountId, budgetId, estMicros, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const found = yield* reader
        .table("gatewayTaskBudgets")
        .index("by_budgetId", (q) => q.eq("budgetId", budgetId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(found) || found.value.accountId !== accountId) {
        return { ok: false, code: "task_budget_not_found", holdMicros: 0 };
      }
      const doc = found.value;
      const safeEst = Math.max(0, Math.trunc(estMicros));
      if (
        doc.status === "closed" ||
        doc.spentUsdMicros + doc.reservedUsdMicros + safeEst > doc.capUsdMicros
      ) {
        return { ok: false, code: "task_budget_exceeded", holdMicros: 0 };
      }
      yield* writer
        .table("gatewayTaskBudgets")
        .patch(doc._id, {
          reservedUsdMicros: doc.reservedUsdMicros + safeEst,
          updatedAtMs: nowMs,
        })
        .pipe(Effect.orDie);
      return { ok: true, holdMicros: safeEst };
    }),
);

const settleTaskBudgetInternal = FunctionImpl.make(
  schema,
  gatewaySpec,
  "settleTaskBudgetInternal",
  ({ accountId, budgetId, holdMicros, actualMicros, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const found = yield* reader
        .table("gatewayTaskBudgets")
        .index("by_budgetId", (q) => q.eq("budgetId", budgetId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(found) || found.value.accountId !== accountId) {
        return { ok: false };
      }
      const doc = found.value;
      const safeHold = Math.min(doc.reservedUsdMicros, Math.max(0, Math.trunc(holdMicros)));
      const safeActual = Math.max(0, Math.trunc(actualMicros));
      yield* writer
        .table("gatewayTaskBudgets")
        .patch(doc._id, {
          spentUsdMicros: doc.spentUsdMicros + safeActual,
          reservedUsdMicros: doc.reservedUsdMicros - safeHold,
          updatedAtMs: nowMs,
        })
        .pipe(Effect.orDie);
      return { ok: true };
    }),
);

const createExperimentInternal = FunctionImpl.make(
  schema,
  gatewaySpec,
  "createExperimentInternal",
  ({ experimentId, accountId, slug, name, variants, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const id = yield* writer
        .table("gatewayExperiments")
        .insert({
          experimentId,
          accountId,
          slug,
          name,
          status: "running",
          variants: [...variants],
          createdAtMs: nowMs,
          updatedAtMs: nowMs,
        })
        .pipe(Effect.orDie);
      const doc = yield* reader
        .table("gatewayExperiments")
        .get(id)
        .pipe(Effect.orDie);
      return doc;
    }),
);

const listExperimentsInternal = FunctionImpl.make(
  schema,
  gatewaySpec,
  "listExperimentsInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const rows = yield* reader
        .table("gatewayExperiments")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .collect()
        .pipe(Effect.orDie);
      return [...rows].sort((a, b) => b.createdAtMs - a.createdAtMs);
    }),
);

const getExperimentInternal = FunctionImpl.make(
  schema,
  gatewaySpec,
  "getExperimentInternal",
  ({ accountId, experimentIdOrSlug }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const byId = yield* reader
        .table("gatewayExperiments")
        .index("by_experimentId", (q) => q.eq("experimentId", experimentIdOrSlug))
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(byId) && byId.value.accountId === accountId) {
        return byId.value;
      }
      const bySlug = yield* reader
        .table("gatewayExperiments")
        .index("by_accountId_slug", (q) =>
          q.eq("accountId", accountId).eq("slug", experimentIdOrSlug),
        )
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(bySlug);
    }),
);

const recordFeedbackInternal = FunctionImpl.make(
  schema,
  gatewaySpec,
  "recordFeedbackInternal",
  ({ feedbackId, accountId, requestId, score, passed, comment, createdAtMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const matched = yield* reader
        .table("gatewayUsageReceipts")
        .index("by_requestId", (q) => q.eq("requestId", requestId))
        .first()
        .pipe(Effect.orDie);
      const receipt =
        Option.isSome(matched) && matched.value.accountId === accountId
          ? matched.value
          : null;
      const id = yield* writer
        .table("gatewayFeedback")
        .insert({
          feedbackId,
          accountId,
          requestId,
          score,
          passed,
          comment,
          experimentSlug: receipt?.experimentSlug ?? null,
          experimentVariant: receipt?.experimentVariant ?? null,
          createdAtMs,
        })
        .pipe(Effect.orDie);
      const doc = yield* reader
        .table("gatewayFeedback")
        .get(id)
        .pipe(Effect.orDie);
      return doc;
    }),
);

const listFeedbackByAccountInternal = FunctionImpl.make(
  schema,
  gatewaySpec,
  "listFeedbackByAccountInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("gatewayFeedback")
        .index("by_accountId_createdAt", (q) => q.eq("accountId", accountId), "desc")
        .take(1000)
        .pipe(Effect.orDie);
    }),
);

const listSellerEarningsInternal = FunctionImpl.make(
  schema,
  gatewaySpec,
  "listSellerEarningsInternal",
  ({ sellerAccountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("pylonSellerEarnings")
        .index(
          "by_sellerAccountId_settledAt",
          (q) => q.eq("sellerAccountId", sellerAccountId),
          "desc",
        )
        .take(1000)
        .pipe(Effect.orDie);
    }),
);

const gatewayImpl = GroupImpl.make(schema, gatewaySpec).pipe(
  Layer.provide([
    recordUsageReceiptInternal,
    listUsageReceiptsByAccountInternal,
    getAutoRechargeInternal,
    upsertAutoRechargeInternal,
    createTaskBudgetInternal,
    listTaskBudgetsInternal,
    getTaskBudgetInternal,
    patchTaskBudgetInternal,
    closeTaskBudgetInternal,
    holdTaskBudgetInternal,
    settleTaskBudgetInternal,
    createExperimentInternal,
    listExperimentsInternal,
    getExperimentInternal,
    recordFeedbackInternal,
    listFeedbackByAccountInternal,
    listSellerEarningsInternal,
  ]),
  GroupImpl.finalize,
);

export default gatewayImpl;
