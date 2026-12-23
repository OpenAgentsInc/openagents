import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../shares.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../shares.spec")["default"]>(databaseSchema, groupLayer);

export default {
["generateShareUploadUrlInternal"]: RegisteredConvexFunction.register({ ...definitions["generateShareUploadUrlInternal"], handler: forward(definitions["generateShareUploadUrlInternal"].handler) }),
["createShareInternal"]: RegisteredConvexFunction.register({ ...definitions["createShareInternal"], handler: forward(definitions["createShareInternal"].handler) }),
["getActiveShareInternal"]: RegisteredConvexFunction.register({ ...definitions["getActiveShareInternal"], handler: forward(definitions["getActiveShareInternal"].handler) }),
["deleteShareInternal"]: RegisteredConvexFunction.register({ ...definitions["deleteShareInternal"], handler: forward(definitions["deleteShareInternal"].handler) }),
["cleanupExpiredSharesInternal"]: RegisteredConvexFunction.register({ ...definitions["cleanupExpiredSharesInternal"], handler: forward(definitions["cleanupExpiredSharesInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../shares.spec")["default"]>;
