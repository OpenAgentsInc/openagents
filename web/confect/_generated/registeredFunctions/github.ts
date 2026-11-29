import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../github.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../github.spec")["default"]>(databaseSchema, groupLayer);

export default {
["getStatus"]: RegisteredConvexFunction.register({ ...definitions["getStatus"], handler: forward(definitions["getStatus"].handler) }),
["disconnect"]: RegisteredConvexFunction.register({ ...definitions["disconnect"], handler: forward(definitions["disconnect"].handler) }),
["setConnectionInternal"]: RegisteredConvexFunction.register({ ...definitions["setConnectionInternal"], handler: forward(definitions["setConnectionInternal"].handler) }),
["getTokenInternal"]: RegisteredConvexFunction.register({ ...definitions["getTokenInternal"], handler: forward(definitions["getTokenInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../github.spec")["default"]>;
