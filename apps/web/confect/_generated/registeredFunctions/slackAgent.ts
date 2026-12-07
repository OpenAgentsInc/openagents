import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../slackAgent.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../slackAgent.spec")["default"]>(databaseSchema, groupLayer);

export default {
["upsertSlackWorkspaceInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertSlackWorkspaceInternal"], handler: forward(definitions["upsertSlackWorkspaceInternal"].handler) }),
["getSlackWorkspaceByTeamInternal"]: RegisteredConvexFunction.register({ ...definitions["getSlackWorkspaceByTeamInternal"], handler: forward(definitions["getSlackWorkspaceByTeamInternal"].handler) }),
["getSlackWorkspaceBySlackTeamInternal"]: RegisteredConvexFunction.register({ ...definitions["getSlackWorkspaceBySlackTeamInternal"], handler: forward(definitions["getSlackWorkspaceBySlackTeamInternal"].handler) }),
["listAllSlackWorkspacesInternal"]: RegisteredConvexFunction.register({ ...definitions["listAllSlackWorkspacesInternal"], handler: forward(definitions["listAllSlackWorkspacesInternal"].handler) }),
["deleteSlackWorkspaceByTeamInternal"]: RegisteredConvexFunction.register({ ...definitions["deleteSlackWorkspaceByTeamInternal"], handler: forward(definitions["deleteSlackWorkspaceByTeamInternal"].handler) }),
["upsertSlackChannelBindingInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertSlackChannelBindingInternal"], handler: forward(definitions["upsertSlackChannelBindingInternal"].handler) }),
["listSlackChannelsByTeamInternal"]: RegisteredConvexFunction.register({ ...definitions["listSlackChannelsByTeamInternal"], handler: forward(definitions["listSlackChannelsByTeamInternal"].handler) }),
["getSlackChannelBindingInternal"]: RegisteredConvexFunction.register({ ...definitions["getSlackChannelBindingInternal"], handler: forward(definitions["getSlackChannelBindingInternal"].handler) }),
["upsertSlackThreadSessionInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertSlackThreadSessionInternal"], handler: forward(definitions["upsertSlackThreadSessionInternal"].handler) }),
["getSlackThreadSessionInternal"]: RegisteredConvexFunction.register({ ...definitions["getSlackThreadSessionInternal"], handler: forward(definitions["getSlackThreadSessionInternal"].handler) }),
["upsertSlackActivityInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertSlackActivityInternal"], handler: forward(definitions["upsertSlackActivityInternal"].handler) }),
["listSlackActivityByTeamInternal"]: RegisteredConvexFunction.register({ ...definitions["listSlackActivityByTeamInternal"], handler: forward(definitions["listSlackActivityByTeamInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../slackAgent.spec")["default"]>;
