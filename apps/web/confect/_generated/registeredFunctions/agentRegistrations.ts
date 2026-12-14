import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../agentRegistrations.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../agentRegistrations.spec")["default"]>(databaseSchema, groupLayer);

export default {
["createRegistrationInternal"]: RegisteredConvexFunction.register({ ...definitions["createRegistrationInternal"], handler: forward(definitions["createRegistrationInternal"].handler) }),
["getRegistrationByClaimCodeInternal"]: RegisteredConvexFunction.register({ ...definitions["getRegistrationByClaimCodeInternal"], handler: forward(definitions["getRegistrationByClaimCodeInternal"].handler) }),
["getRegistrationByIdInternal"]: RegisteredConvexFunction.register({ ...definitions["getRegistrationByIdInternal"], handler: forward(definitions["getRegistrationByIdInternal"].handler) }),
["getRegistrationByTokenHashInternal"]: RegisteredConvexFunction.register({ ...definitions["getRegistrationByTokenHashInternal"], handler: forward(definitions["getRegistrationByTokenHashInternal"].handler) }),
["completeRegistrationInternal"]: RegisteredConvexFunction.register({ ...definitions["completeRegistrationInternal"], handler: forward(definitions["completeRegistrationInternal"].handler) }),
["pollRegistrationInternal"]: RegisteredConvexFunction.register({ ...definitions["pollRegistrationInternal"], handler: forward(definitions["pollRegistrationInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../agentRegistrations.spec")["default"]>;
