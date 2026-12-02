import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../mcpCredentials.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../mcpCredentials.spec")["default"]>(databaseSchema, groupLayer);

export default {
["getCredentialInternal"]: RegisteredConvexFunction.register({ ...definitions["getCredentialInternal"], handler: forward(definitions["getCredentialInternal"].handler) }),
["listProjectConnectorsAndTokensInternal"]: RegisteredConvexFunction.register({ ...definitions["listProjectConnectorsAndTokensInternal"], handler: forward(definitions["listProjectConnectorsAndTokensInternal"].handler) }),
["listTokensByResourceInternal"]: RegisteredConvexFunction.register({ ...definitions["listTokensByResourceInternal"], handler: forward(definitions["listTokensByResourceInternal"].handler) }),
["upsertCredentialInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertCredentialInternal"], handler: forward(definitions["upsertCredentialInternal"].handler) }),
["deleteCredentialInternal"]: RegisteredConvexFunction.register({ ...definitions["deleteCredentialInternal"], handler: forward(definitions["deleteCredentialInternal"].handler) }),
["deleteConnectorCascadeInternal"]: RegisteredConvexFunction.register({ ...definitions["deleteConnectorCascadeInternal"], handler: forward(definitions["deleteConnectorCascadeInternal"].handler) }),
["consumePendingAuthInternal"]: RegisteredConvexFunction.register({ ...definitions["consumePendingAuthInternal"], handler: forward(definitions["consumePendingAuthInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../mcpCredentials.spec")["default"]>;
