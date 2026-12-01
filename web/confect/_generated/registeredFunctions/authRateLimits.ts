import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../authRateLimits.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../authRateLimits.spec")["default"]>(databaseSchema, groupLayer);

export default {
["checkAndConsumeMagicStart"]: RegisteredConvexFunction.register({ ...definitions["checkAndConsumeMagicStart"], handler: forward(definitions["checkAndConsumeMagicStart"].handler) }),
["checkMagicVerifyAllowed"]: RegisteredConvexFunction.register({ ...definitions["checkMagicVerifyAllowed"], handler: forward(definitions["checkMagicVerifyAllowed"].handler) }),
["recordMagicVerifyFailure"]: RegisteredConvexFunction.register({ ...definitions["recordMagicVerifyFailure"], handler: forward(definitions["recordMagicVerifyFailure"].handler) }),
["resetMagicVerify"]: RegisteredConvexFunction.register({ ...definitions["resetMagicVerify"], handler: forward(definitions["resetMagicVerify"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../authRateLimits.spec")["default"]>;
