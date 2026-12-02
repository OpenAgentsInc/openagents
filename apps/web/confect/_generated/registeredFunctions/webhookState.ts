import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../webhookState.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../webhookState.spec")["default"]>(databaseSchema, groupLayer);

export default {
["claimDeliveryInternal"]: RegisteredConvexFunction.register({ ...definitions["claimDeliveryInternal"], handler: forward(definitions["claimDeliveryInternal"].handler) }),
["hasDeliveryInternal"]: RegisteredConvexFunction.register({ ...definitions["hasDeliveryInternal"], handler: forward(definitions["hasDeliveryInternal"].handler) }),
["tryIncrementPrFixIterationInternal"]: RegisteredConvexFunction.register({ ...definitions["tryIncrementPrFixIterationInternal"], handler: forward(definitions["tryIncrementPrFixIterationInternal"].handler) }),
["getPrFixIterationInternal"]: RegisteredConvexFunction.register({ ...definitions["getPrFixIterationInternal"], handler: forward(definitions["getPrFixIterationInternal"].handler) }),
["resetPrFixIterationInternal"]: RegisteredConvexFunction.register({ ...definitions["resetPrFixIterationInternal"], handler: forward(definitions["resetPrFixIterationInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../webhookState.spec")["default"]>;
