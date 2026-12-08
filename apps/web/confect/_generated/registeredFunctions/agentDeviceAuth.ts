import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../agentDeviceAuth.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../agentDeviceAuth.spec")["default"]>(databaseSchema, groupLayer);

export default {
["createDeviceCodeInternal"]: RegisteredConvexFunction.register({ ...definitions["createDeviceCodeInternal"], handler: forward(definitions["createDeviceCodeInternal"].handler) }),
["getDeviceCodeByUserCodeInternal"]: RegisteredConvexFunction.register({ ...definitions["getDeviceCodeByUserCodeInternal"], handler: forward(definitions["getDeviceCodeByUserCodeInternal"].handler) }),
["approveDeviceCodeInternal"]: RegisteredConvexFunction.register({ ...definitions["approveDeviceCodeInternal"], handler: forward(definitions["approveDeviceCodeInternal"].handler) }),
["denyDeviceCodeInternal"]: RegisteredConvexFunction.register({ ...definitions["denyDeviceCodeInternal"], handler: forward(definitions["denyDeviceCodeInternal"].handler) }),
["pollDeviceCodeInternal"]: RegisteredConvexFunction.register({ ...definitions["pollDeviceCodeInternal"], handler: forward(definitions["pollDeviceCodeInternal"].handler) }),
["recordIssuedAgentTokenInternal"]: RegisteredConvexFunction.register({ ...definitions["recordIssuedAgentTokenInternal"], handler: forward(definitions["recordIssuedAgentTokenInternal"].handler) }),
["listAgentTokensByAccountInternal"]: RegisteredConvexFunction.register({ ...definitions["listAgentTokensByAccountInternal"], handler: forward(definitions["listAgentTokensByAccountInternal"].handler) }),
["revokeAgentTokenInternal"]: RegisteredConvexFunction.register({ ...definitions["revokeAgentTokenInternal"], handler: forward(definitions["revokeAgentTokenInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../agentDeviceAuth.spec")["default"]>;
