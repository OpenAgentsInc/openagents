import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../browserSessions.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../browserSessions.spec")["default"]>(databaseSchema, groupLayer);

export default {
["listByAccount"]: RegisteredConvexFunction.register({ ...definitions["listByAccount"], handler: forward(definitions["listByAccount"].handler) }),
["getById"]: RegisteredConvexFunction.register({ ...definitions["getById"], handler: forward(definitions["getById"].handler) }),
["touchLastUsed"]: RegisteredConvexFunction.register({ ...definitions["touchLastUsed"], handler: forward(definitions["touchLastUsed"].handler) }),
["revoke"]: RegisteredConvexFunction.register({ ...definitions["revoke"], handler: forward(definitions["revoke"].handler) }),
["wipeAll"]: RegisteredConvexFunction.register({ ...definitions["wipeAll"], handler: forward(definitions["wipeAll"].handler) }),
["listByAccountInternal"]: RegisteredConvexFunction.register({ ...definitions["listByAccountInternal"], handler: forward(definitions["listByAccountInternal"].handler) }),
["getByIdInternal"]: RegisteredConvexFunction.register({ ...definitions["getByIdInternal"], handler: forward(definitions["getByIdInternal"].handler) }),
["upsertEncrypted"]: RegisteredConvexFunction.register({ ...definitions["upsertEncrypted"], handler: forward(definitions["upsertEncrypted"].handler) }),
["touchLastUsedInternal"]: RegisteredConvexFunction.register({ ...definitions["touchLastUsedInternal"], handler: forward(definitions["touchLastUsedInternal"].handler) }),
["revokeInternal"]: RegisteredConvexFunction.register({ ...definitions["revokeInternal"], handler: forward(definitions["revokeInternal"].handler) }),
["wipeAllInternal"]: RegisteredConvexFunction.register({ ...definitions["wipeAllInternal"], handler: forward(definitions["wipeAllInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../browserSessions.spec")["default"]>;
