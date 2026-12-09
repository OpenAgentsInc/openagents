import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../mesh.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../mesh.spec")["default"]>(databaseSchema, groupLayer);

export default {
["getEarnPreferencesInternal"]: RegisteredConvexFunction.register({ ...definitions["getEarnPreferencesInternal"], handler: forward(definitions["getEarnPreferencesInternal"].handler) }),
["upsertEarnPreferencesInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertEarnPreferencesInternal"], handler: forward(definitions["upsertEarnPreferencesInternal"].handler) }),
["listApiKeysByAccountInternal"]: RegisteredConvexFunction.register({ ...definitions["listApiKeysByAccountInternal"], handler: forward(definitions["listApiKeysByAccountInternal"].handler) }),
["getApiKeyByHashInternal"]: RegisteredConvexFunction.register({ ...definitions["getApiKeyByHashInternal"], handler: forward(definitions["getApiKeyByHashInternal"].handler) }),
["getApiKeyByIdInternal"]: RegisteredConvexFunction.register({ ...definitions["getApiKeyByIdInternal"], handler: forward(definitions["getApiKeyByIdInternal"].handler) }),
["createApiKeyInternal"]: RegisteredConvexFunction.register({ ...definitions["createApiKeyInternal"], handler: forward(definitions["createApiKeyInternal"].handler) }),
["updateApiKeyInternal"]: RegisteredConvexFunction.register({ ...definitions["updateApiKeyInternal"], handler: forward(definitions["updateApiKeyInternal"].handler) }),
["revokeApiKeyInternal"]: RegisteredConvexFunction.register({ ...definitions["revokeApiKeyInternal"], handler: forward(definitions["revokeApiKeyInternal"].handler) }),
["touchApiKeyLastUsedInternal"]: RegisteredConvexFunction.register({ ...definitions["touchApiKeyLastUsedInternal"], handler: forward(definitions["touchApiKeyLastUsedInternal"].handler) }),
["listForgeJobsByAccountInternal"]: RegisteredConvexFunction.register({ ...definitions["listForgeJobsByAccountInternal"], handler: forward(definitions["listForgeJobsByAccountInternal"].handler) }),
["getForgeJobByIdInternal"]: RegisteredConvexFunction.register({ ...definitions["getForgeJobByIdInternal"], handler: forward(definitions["getForgeJobByIdInternal"].handler) }),
["createForgeJobInternal"]: RegisteredConvexFunction.register({ ...definitions["createForgeJobInternal"], handler: forward(definitions["createForgeJobInternal"].handler) }),
["updateForgeJobInternal"]: RegisteredConvexFunction.register({ ...definitions["updateForgeJobInternal"], handler: forward(definitions["updateForgeJobInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../mesh.spec")["default"]>;
