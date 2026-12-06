import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../managedAgents.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../managedAgents.spec")["default"]>(databaseSchema, groupLayer);

export default {
["upsertAgentInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertAgentInternal"], handler: forward(definitions["upsertAgentInternal"].handler) }),
["archiveAgentInternal"]: RegisteredConvexFunction.register({ ...definitions["archiveAgentInternal"], handler: forward(definitions["archiveAgentInternal"].handler) }),
["getAgentInternal"]: RegisteredConvexFunction.register({ ...definitions["getAgentInternal"], handler: forward(definitions["getAgentInternal"].handler) }),
["listAgentsByOwnerInternal"]: RegisteredConvexFunction.register({ ...definitions["listAgentsByOwnerInternal"], handler: forward(definitions["listAgentsByOwnerInternal"].handler) }),
["listAgentVersionsInternal"]: RegisteredConvexFunction.register({ ...definitions["listAgentVersionsInternal"], handler: forward(definitions["listAgentVersionsInternal"].handler) }),
["createManagedSessionInternal"]: RegisteredConvexFunction.register({ ...definitions["createManagedSessionInternal"], handler: forward(definitions["createManagedSessionInternal"].handler) }),
["appendManagedSessionEventsInternal"]: RegisteredConvexFunction.register({ ...definitions["appendManagedSessionEventsInternal"], handler: forward(definitions["appendManagedSessionEventsInternal"].handler) }),
["upsertManagedSessionThreadInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertManagedSessionThreadInternal"], handler: forward(definitions["upsertManagedSessionThreadInternal"].handler) }),
["listManagedSessionEventsInternal"]: RegisteredConvexFunction.register({ ...definitions["listManagedSessionEventsInternal"], handler: forward(definitions["listManagedSessionEventsInternal"].handler) }),
["upsertManagedSessionResourceInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertManagedSessionResourceInternal"], handler: forward(definitions["upsertManagedSessionResourceInternal"].handler) }),
["listManagedSessionResourcesInternal"]: RegisteredConvexFunction.register({ ...definitions["listManagedSessionResourcesInternal"], handler: forward(definitions["listManagedSessionResourcesInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../managedAgents.spec")["default"]>;
