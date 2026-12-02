import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../desktop.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../desktop.spec")["default"]>(databaseSchema, groupLayer);

export default {
["registerHost"]: RegisteredConvexFunction.register({ ...definitions["registerHost"], handler: forward(definitions["registerHost"].handler) }),
["heartbeatHost"]: RegisteredConvexFunction.register({ ...definitions["heartbeatHost"], handler: forward(definitions["heartbeatHost"].handler) }),
["listHosts"]: RegisteredConvexFunction.register({ ...definitions["listHosts"], handler: forward(definitions["listHosts"].handler) }),
["issueGrant"]: RegisteredConvexFunction.register({ ...definitions["issueGrant"], handler: forward(definitions["issueGrant"].handler) }),
["revokeHost"]: RegisteredConvexFunction.register({ ...definitions["revokeHost"], handler: forward(definitions["revokeHost"].handler) }),
["enqueueExec"]: RegisteredConvexFunction.register({ ...definitions["enqueueExec"], handler: forward(definitions["enqueueExec"].handler) }),
["pendingForHost"]: RegisteredConvexFunction.register({ ...definitions["pendingForHost"], handler: forward(definitions["pendingForHost"].handler) }),
["claimExec"]: RegisteredConvexFunction.register({ ...definitions["claimExec"], handler: forward(definitions["claimExec"].handler) }),
["completeExec"]: RegisteredConvexFunction.register({ ...definitions["completeExec"], handler: forward(definitions["completeExec"].handler) }),
["watchExec"]: RegisteredConvexFunction.register({ ...definitions["watchExec"], handler: forward(definitions["watchExec"].handler) }),
["listAudit"]: RegisteredConvexFunction.register({ ...definitions["listAudit"], handler: forward(definitions["listAudit"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../desktop.spec")["default"]>;
