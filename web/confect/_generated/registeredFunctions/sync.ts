import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../sync.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../sync.spec")["default"]>(databaseSchema, groupLayer);

export default {
["applySync"]: RegisteredConvexFunction.register({ ...definitions["applySync"], handler: forward(definitions["applySync"].handler) }),
["getOperation"]: RegisteredConvexFunction.register({ ...definitions["getOperation"], handler: forward(definitions["getOperation"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../sync.spec")["default"]>;
