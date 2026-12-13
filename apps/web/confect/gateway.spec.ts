import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import gatewayAutoRechargeTable from "./_generated/tables/gatewayAutoRecharge";
import gatewayExperimentsTable from "./_generated/tables/gatewayExperiments";
import gatewayFeedbackTable from "./_generated/tables/gatewayFeedback";
import gatewayTaskBudgetsTable from "./_generated/tables/gatewayTaskBudgets";
import gatewayUsageReceiptsTable from "./_generated/tables/gatewayUsageReceipts";
import pylonSellerEarningsTable from "./_generated/tables/pylonSellerEarnings";
import { GatewayExperimentVariantRowSchema } from "./tables/gatewayExperiments";

const gatewaySpec = GroupSpec.make()
  .addFunction(
    FunctionSpec.internalMutation({
      name: "recordUsageReceiptInternal",
      args: () => ({
        requestId: Schema.String,
        accountId: Schema.String,
        teamId: Schema.NullOr(Schema.String),
        apiKeyId: Schema.NullOr(Schema.String),
        apiKeyLabel: Schema.NullOr(Schema.String),
        model: Schema.String,
        endpoint: Schema.String,
        status: Schema.Literals(["settled", "failed"]),
        promptTokens: Schema.Number,
        completionTokens: Schema.Number,
        cacheReadInputTokens: Schema.Number,
        cacheWriteInputTokens: Schema.Number,
        cacheReported: Schema.Boolean,
        billedCostUsdMicros: Schema.Number,
        listCostUsdMicros: Schema.Number,
        savedUsdMicros: Schema.Number,
        plane: Schema.NullOr(Schema.Literals([0, 1, 2, 3, 4])),
        atLevel: Schema.NullOr(Schema.Literals([1, 2, 3, 4])),
        modelMerkleRoot: Schema.NullOr(Schema.String),
        totalLatencyMs: Schema.Number,
        timeToFirstTokenMs: Schema.NullOr(Schema.Number),
        routingOverheadMs: Schema.NullOr(Schema.Number),
        experimentSlug: Schema.NullOr(Schema.String),
        experimentVariant: Schema.NullOr(Schema.String),
        taskBudgetId: Schema.NullOr(Schema.String),
        sellerAccountId: Schema.NullOr(Schema.String),
        createdAtMs: Schema.Number,
        completedAtMs: Schema.Number,
        earningId: Schema.optional(Schema.String),
      }),
      returns: () => Schema.Struct({ ok: Schema.Boolean }),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listUsageReceiptsByAccountInternal",
      args: () => ({
        accountId: Schema.String,
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(gatewayUsageReceiptsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getAutoRechargeInternal",
      args: () => ({ accountId: Schema.String }),
      returns: () => Schema.NullOr(gatewayAutoRechargeTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertAutoRechargeInternal",
      args: () => ({
        accountId: Schema.String,
        enabled: Schema.Boolean,
        thresholdUsdMicros: Schema.Number,
        rechargeAmountUsdMicros: Schema.Number,
        updatedAtMs: Schema.Number,
      }),
      returns: () => Schema.NullOr(gatewayAutoRechargeTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "createTaskBudgetInternal",
      args: () => ({
        budgetId: Schema.String,
        accountId: Schema.String,
        keyId: Schema.String,
        label: Schema.String,
        capUsdMicros: Schema.Number,
        createdAtMs: Schema.Number,
      }),
      returns: () => Schema.NullOr(gatewayTaskBudgetsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listTaskBudgetsInternal",
      args: () => ({
        accountId: Schema.String,
        keyId: Schema.optional(Schema.String),
      }),
      returns: () => Schema.Array(gatewayTaskBudgetsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getTaskBudgetInternal",
      args: () => ({ budgetId: Schema.String }),
      returns: () => Schema.NullOr(gatewayTaskBudgetsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "patchTaskBudgetInternal",
      args: () => ({
        accountId: Schema.String,
        keyId: Schema.String,
        budgetId: Schema.String,
        label: Schema.optional(Schema.String),
        capUsdMicros: Schema.optional(Schema.Number),
        updatedAtMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          code: Schema.optional(Schema.String),
          budget: Schema.NullOr(gatewayTaskBudgetsTable.Doc),
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "closeTaskBudgetInternal",
      args: () => ({
        accountId: Schema.String,
        keyId: Schema.String,
        budgetId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          code: Schema.optional(Schema.String),
          budget: Schema.NullOr(gatewayTaskBudgetsTable.Doc),
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "holdTaskBudgetInternal",
      args: () => ({
        accountId: Schema.String,
        budgetId: Schema.String,
        estMicros: Schema.Number,
        nowMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          code: Schema.optional(Schema.String),
          holdMicros: Schema.Number,
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "settleTaskBudgetInternal",
      args: () => ({
        accountId: Schema.String,
        budgetId: Schema.String,
        holdMicros: Schema.Number,
        actualMicros: Schema.Number,
        nowMs: Schema.Number,
      }),
      returns: () => Schema.Struct({ ok: Schema.Boolean }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "createExperimentInternal",
      args: () => ({
        experimentId: Schema.String,
        accountId: Schema.String,
        slug: Schema.String,
        name: Schema.String,
        variants: Schema.Array(GatewayExperimentVariantRowSchema),
        nowMs: Schema.Number,
      }),
      returns: () => Schema.NullOr(gatewayExperimentsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listExperimentsInternal",
      args: () => ({ accountId: Schema.String }),
      returns: () => Schema.Array(gatewayExperimentsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getExperimentInternal",
      args: () => ({
        accountId: Schema.String,
        experimentIdOrSlug: Schema.String,
      }),
      returns: () => Schema.NullOr(gatewayExperimentsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "recordFeedbackInternal",
      args: () => ({
        feedbackId: Schema.String,
        accountId: Schema.String,
        requestId: Schema.String,
        score: Schema.Number,
        passed: Schema.NullOr(Schema.Boolean),
        comment: Schema.NullOr(Schema.String),
        createdAtMs: Schema.Number,
      }),
      returns: () => Schema.NullOr(gatewayFeedbackTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listFeedbackByAccountInternal",
      args: () => ({ accountId: Schema.String }),
      returns: () => Schema.Array(gatewayFeedbackTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listSellerEarningsInternal",
      args: () => ({ sellerAccountId: Schema.String }),
      returns: () => Schema.Array(pylonSellerEarningsTable.Doc),
    }),
  );

export default gatewaySpec;
