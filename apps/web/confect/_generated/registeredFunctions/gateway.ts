import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../gateway.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../gateway.spec")["default"]>(databaseSchema, groupLayer);

export default {
["recordUsageReceiptInternal"]: RegisteredConvexFunction.register({ ...definitions["recordUsageReceiptInternal"], handler: forward(definitions["recordUsageReceiptInternal"].handler) }),
["listUsageReceiptsByAccountInternal"]: RegisteredConvexFunction.register({ ...definitions["listUsageReceiptsByAccountInternal"], handler: forward(definitions["listUsageReceiptsByAccountInternal"].handler) }),
["getAutoRechargeInternal"]: RegisteredConvexFunction.register({ ...definitions["getAutoRechargeInternal"], handler: forward(definitions["getAutoRechargeInternal"].handler) }),
["upsertAutoRechargeInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertAutoRechargeInternal"], handler: forward(definitions["upsertAutoRechargeInternal"].handler) }),
["createTaskBudgetInternal"]: RegisteredConvexFunction.register({ ...definitions["createTaskBudgetInternal"], handler: forward(definitions["createTaskBudgetInternal"].handler) }),
["listTaskBudgetsInternal"]: RegisteredConvexFunction.register({ ...definitions["listTaskBudgetsInternal"], handler: forward(definitions["listTaskBudgetsInternal"].handler) }),
["getTaskBudgetInternal"]: RegisteredConvexFunction.register({ ...definitions["getTaskBudgetInternal"], handler: forward(definitions["getTaskBudgetInternal"].handler) }),
["patchTaskBudgetInternal"]: RegisteredConvexFunction.register({ ...definitions["patchTaskBudgetInternal"], handler: forward(definitions["patchTaskBudgetInternal"].handler) }),
["closeTaskBudgetInternal"]: RegisteredConvexFunction.register({ ...definitions["closeTaskBudgetInternal"], handler: forward(definitions["closeTaskBudgetInternal"].handler) }),
["holdTaskBudgetInternal"]: RegisteredConvexFunction.register({ ...definitions["holdTaskBudgetInternal"], handler: forward(definitions["holdTaskBudgetInternal"].handler) }),
["settleTaskBudgetInternal"]: RegisteredConvexFunction.register({ ...definitions["settleTaskBudgetInternal"], handler: forward(definitions["settleTaskBudgetInternal"].handler) }),
["createExperimentInternal"]: RegisteredConvexFunction.register({ ...definitions["createExperimentInternal"], handler: forward(definitions["createExperimentInternal"].handler) }),
["listExperimentsInternal"]: RegisteredConvexFunction.register({ ...definitions["listExperimentsInternal"], handler: forward(definitions["listExperimentsInternal"].handler) }),
["getExperimentInternal"]: RegisteredConvexFunction.register({ ...definitions["getExperimentInternal"], handler: forward(definitions["getExperimentInternal"].handler) }),
["recordFeedbackInternal"]: RegisteredConvexFunction.register({ ...definitions["recordFeedbackInternal"], handler: forward(definitions["recordFeedbackInternal"].handler) }),
["listFeedbackByAccountInternal"]: RegisteredConvexFunction.register({ ...definitions["listFeedbackByAccountInternal"], handler: forward(definitions["listFeedbackByAccountInternal"].handler) }),
["listSellerEarningsInternal"]: RegisteredConvexFunction.register({ ...definitions["listSellerEarningsInternal"], handler: forward(definitions["listSellerEarningsInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../gateway.spec")["default"]>;
