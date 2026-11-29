import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../turns.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../turns.spec")["default"]>(databaseSchema, groupLayer);

export default {
["recordStart"]: RegisteredConvexFunction.register({ ...definitions["recordStart"], handler: forward(definitions["recordStart"].handler) }),
["get"]: RegisteredConvexFunction.register({ ...definitions["get"], handler: forward(definitions["get"].handler) }),
["listByConversation"]: RegisteredConvexFunction.register({ ...definitions["listByConversation"], handler: forward(definitions["listByConversation"].handler) }),
["requestStop"]: RegisteredConvexFunction.register({ ...definitions["requestStop"], handler: forward(definitions["requestStop"].handler) }),
["updateCheckpoint"]: RegisteredConvexFunction.register({ ...definitions["updateCheckpoint"], handler: forward(definitions["updateCheckpoint"].handler) }),
["listRecoverable"]: RegisteredConvexFunction.register({ ...definitions["listRecoverable"], handler: forward(definitions["listRecoverable"].handler) }),
["claimTurnForResume"]: RegisteredConvexFunction.register({ ...definitions["claimTurnForResume"], handler: forward(definitions["claimTurnForResume"].handler) }),
["listRecoverableInternal"]: RegisteredConvexFunction.register({ ...definitions["listRecoverableInternal"], handler: forward(definitions["listRecoverableInternal"].handler) }),
["claimTurnForResumeInternal"]: RegisteredConvexFunction.register({ ...definitions["claimTurnForResumeInternal"], handler: forward(definitions["claimTurnForResumeInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../turns.spec")["default"]>;
