import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../conversations.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../conversations.spec")["default"]>(databaseSchema, groupLayer);

export default {
["list"]: RegisteredConvexFunction.register({ ...definitions["list"], handler: forward(definitions["list"].handler) }),
["get"]: RegisteredConvexFunction.register({ ...definitions["get"], handler: forward(definitions["get"].handler) }),
["ensure"]: RegisteredConvexFunction.register({ ...definitions["ensure"], handler: forward(definitions["ensure"].handler) }),
["updateMeta"]: RegisteredConvexFunction.register({ ...definitions["updateMeta"], handler: forward(definitions["updateMeta"].handler) }),
["forkConversation"]: RegisteredConvexFunction.register({ ...definitions["forkConversation"], handler: forward(definitions["forkConversation"].handler) }),
["settleConversation"]: RegisteredConvexFunction.register({ ...definitions["settleConversation"], handler: forward(definitions["settleConversation"].handler) }),
["snoozeConversation"]: RegisteredConvexFunction.register({ ...definitions["snoozeConversation"], handler: forward(definitions["snoozeConversation"].handler) }),
["markReadState"]: RegisteredConvexFunction.register({ ...definitions["markReadState"], handler: forward(definitions["markReadState"].handler) }),
["promoteSideChat"]: RegisteredConvexFunction.register({ ...definitions["promoteSideChat"], handler: forward(definitions["promoteSideChat"].handler) }),
["deleteConversation"]: RegisteredConvexFunction.register({ ...definitions["deleteConversation"], handler: forward(definitions["deleteConversation"].handler) }),
["autoSettleInactiveInternal"]: RegisteredConvexFunction.register({ ...definitions["autoSettleInactiveInternal"], handler: forward(definitions["autoSettleInactiveInternal"].handler) }),
["autoSettleForMergedPrInternal"]: RegisteredConvexFunction.register({ ...definitions["autoSettleForMergedPrInternal"], handler: forward(definitions["autoSettleForMergedPrInternal"].handler) }),
["deleteCascadeBatch"]: RegisteredConvexFunction.register({ ...definitions["deleteCascadeBatch"], handler: forward(definitions["deleteCascadeBatch"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../conversations.spec")["default"]>;
