import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../agentRuntimes.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../agentRuntimes.spec")["default"]>(databaseSchema, groupLayer);

export default {
["listByAccount"]: RegisteredConvexFunction.register({ ...definitions["listByAccount"], handler: forward(definitions["listByAccount"].handler) }),
["listByTeam"]: RegisteredConvexFunction.register({ ...definitions["listByTeam"], handler: forward(definitions["listByTeam"].handler) }),
["getById"]: RegisteredConvexFunction.register({ ...definitions["getById"], handler: forward(definitions["getById"].handler) }),
["upsert"]: RegisteredConvexFunction.register({ ...definitions["upsert"], handler: forward(definitions["upsert"].handler) }),
["patchStatus"]: RegisteredConvexFunction.register({ ...definitions["patchStatus"], handler: forward(definitions["patchStatus"].handler) }),
["remove"]: RegisteredConvexFunction.register({ ...definitions["remove"], handler: forward(definitions["remove"].handler) }),
["listByAccountInternal"]: RegisteredConvexFunction.register({ ...definitions["listByAccountInternal"], handler: forward(definitions["listByAccountInternal"].handler) }),
["listByTeamInternal"]: RegisteredConvexFunction.register({ ...definitions["listByTeamInternal"], handler: forward(definitions["listByTeamInternal"].handler) }),
["getByIdInternal"]: RegisteredConvexFunction.register({ ...definitions["getByIdInternal"], handler: forward(definitions["getByIdInternal"].handler) }),
["upsertInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertInternal"], handler: forward(definitions["upsertInternal"].handler) }),
["patchStatusInternal"]: RegisteredConvexFunction.register({ ...definitions["patchStatusInternal"], handler: forward(definitions["patchStatusInternal"].handler) }),
["removeInternal"]: RegisteredConvexFunction.register({ ...definitions["removeInternal"], handler: forward(definitions["removeInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../agentRuntimes.spec")["default"]>;
