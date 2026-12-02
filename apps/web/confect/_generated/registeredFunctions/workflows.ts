import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../workflows.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../workflows.spec")["default"]>(databaseSchema, groupLayer);

export default {
["listProjectWorkflowState"]: RegisteredConvexFunction.register({ ...definitions["listProjectWorkflowState"], handler: forward(definitions["listProjectWorkflowState"].handler) }),
["upsertWorkflowInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertWorkflowInternal"], handler: forward(definitions["upsertWorkflowInternal"].handler) }),
["deleteWorkflowInternal"]: RegisteredConvexFunction.register({ ...definitions["deleteWorkflowInternal"], handler: forward(definitions["deleteWorkflowInternal"].handler) }),
["listWorkflowsInternal"]: RegisteredConvexFunction.register({ ...definitions["listWorkflowsInternal"], handler: forward(definitions["listWorkflowsInternal"].handler) }),
["getWorkflowInternal"]: RegisteredConvexFunction.register({ ...definitions["getWorkflowInternal"], handler: forward(definitions["getWorkflowInternal"].handler) }),
["upsertRunInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertRunInternal"], handler: forward(definitions["upsertRunInternal"].handler) }),
["getRunInternal"]: RegisteredConvexFunction.register({ ...definitions["getRunInternal"], handler: forward(definitions["getRunInternal"].handler) }),
["getRunByIdempotencyInternal"]: RegisteredConvexFunction.register({ ...definitions["getRunByIdempotencyInternal"], handler: forward(definitions["getRunByIdempotencyInternal"].handler) }),
["listRunsInternal"]: RegisteredConvexFunction.register({ ...definitions["listRunsInternal"], handler: forward(definitions["listRunsInternal"].handler) }),
["kvGetInternal"]: RegisteredConvexFunction.register({ ...definitions["kvGetInternal"], handler: forward(definitions["kvGetInternal"].handler) }),
["kvSetInternal"]: RegisteredConvexFunction.register({ ...definitions["kvSetInternal"], handler: forward(definitions["kvSetInternal"].handler) }),
["kvDeleteInternal"]: RegisteredConvexFunction.register({ ...definitions["kvDeleteInternal"], handler: forward(definitions["kvDeleteInternal"].handler) }),
["kvListInternal"]: RegisteredConvexFunction.register({ ...definitions["kvListInternal"], handler: forward(definitions["kvListInternal"].handler) }),
["kvApplyBatchInternal"]: RegisteredConvexFunction.register({ ...definitions["kvApplyBatchInternal"], handler: forward(definitions["kvApplyBatchInternal"].handler) }),
["enqueueSignalInternal"]: RegisteredConvexFunction.register({ ...definitions["enqueueSignalInternal"], handler: forward(definitions["enqueueSignalInternal"].handler) }),
["consumeSignalInternal"]: RegisteredConvexFunction.register({ ...definitions["consumeSignalInternal"], handler: forward(definitions["consumeSignalInternal"].handler) }),
["listBufferedSignalsInternal"]: RegisteredConvexFunction.register({ ...definitions["listBufferedSignalsInternal"], handler: forward(definitions["listBufferedSignalsInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../workflows.spec")["default"]>;
