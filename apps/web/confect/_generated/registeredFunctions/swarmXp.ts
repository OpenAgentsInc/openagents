import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../swarmXp.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../swarmXp.spec")["default"]>(databaseSchema, groupLayer);

export default {
["upsertIdentityLinkInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertIdentityLinkInternal"], handler: forward(definitions["upsertIdentityLinkInternal"].handler) }),
["listIdentityLinksByAccountInternal"]: RegisteredConvexFunction.register({ ...definitions["listIdentityLinksByAccountInternal"], handler: forward(definitions["listIdentityLinksByAccountInternal"].handler) }),
["recordVerifiedAwardInternal"]: RegisteredConvexFunction.register({ ...definitions["recordVerifiedAwardInternal"], handler: forward(definitions["recordVerifiedAwardInternal"].handler) }),
["listVerifiedAwardsByAccountInternal"]: RegisteredConvexFunction.register({ ...definitions["listVerifiedAwardsByAccountInternal"], handler: forward(definitions["listVerifiedAwardsByAccountInternal"].handler) }),
["revokeVerifiedAwardInternal"]: RegisteredConvexFunction.register({ ...definitions["revokeVerifiedAwardInternal"], handler: forward(definitions["revokeVerifiedAwardInternal"].handler) }),
["revokeVerifiedAwardsByReceiptInternal"]: RegisteredConvexFunction.register({ ...definitions["revokeVerifiedAwardsByReceiptInternal"], handler: forward(definitions["revokeVerifiedAwardsByReceiptInternal"].handler) }),
["getRewardEpochInternal"]: RegisteredConvexFunction.register({ ...definitions["getRewardEpochInternal"], handler: forward(definitions["getRewardEpochInternal"].handler) }),
["reserveEpochBudgetInternal"]: RegisteredConvexFunction.register({ ...definitions["reserveEpochBudgetInternal"], handler: forward(definitions["reserveEpochBudgetInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../swarmXp.spec")["default"]>;
