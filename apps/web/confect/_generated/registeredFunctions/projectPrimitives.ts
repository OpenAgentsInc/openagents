import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../projectPrimitives.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../projectPrimitives.spec")["default"]>(databaseSchema, groupLayer);

export default {
["upsertInteractionInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertInteractionInternal"], handler: forward(definitions["upsertInteractionInternal"].handler) }),
["resolveInteractionInternal"]: RegisteredConvexFunction.register({ ...definitions["resolveInteractionInternal"], handler: forward(definitions["resolveInteractionInternal"].handler) }),
["getInteractionByReplyTokenInternal"]: RegisteredConvexFunction.register({ ...definitions["getInteractionByReplyTokenInternal"], handler: forward(definitions["getInteractionByReplyTokenInternal"].handler) }),
["listProjectInteractions"]: RegisteredConvexFunction.register({ ...definitions["listProjectInteractions"], handler: forward(definitions["listProjectInteractions"].handler) }),
["listAttentionInbox"]: RegisteredConvexFunction.register({ ...definitions["listAttentionInbox"], handler: forward(definitions["listAttentionInbox"].handler) }),
["upsertWorkItemInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertWorkItemInternal"], handler: forward(definitions["upsertWorkItemInternal"].handler) }),
["listProjectWorkItems"]: RegisteredConvexFunction.register({ ...definitions["listProjectWorkItems"], handler: forward(definitions["listProjectWorkItems"].handler) }),
["appendLibraryRevisionInternal"]: RegisteredConvexFunction.register({ ...definitions["appendLibraryRevisionInternal"], handler: forward(definitions["appendLibraryRevisionInternal"].handler) }),
["listLibraryRevisions"]: RegisteredConvexFunction.register({ ...definitions["listLibraryRevisions"], handler: forward(definitions["listLibraryRevisions"].handler) }),
["listWorkItemsByProjectInternal"]: RegisteredConvexFunction.register({ ...definitions["listWorkItemsByProjectInternal"], handler: forward(definitions["listWorkItemsByProjectInternal"].handler) }),
["listLibraryRevisionsInternal"]: RegisteredConvexFunction.register({ ...definitions["listLibraryRevisionsInternal"], handler: forward(definitions["listLibraryRevisionsInternal"].handler) }),
["upsertAttentionRoutingRuleInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertAttentionRoutingRuleInternal"], handler: forward(definitions["upsertAttentionRoutingRuleInternal"].handler) }),
["listAttentionRoutingRulesInternal"]: RegisteredConvexFunction.register({ ...definitions["listAttentionRoutingRulesInternal"], handler: forward(definitions["listAttentionRoutingRulesInternal"].handler) }),
["deleteAttentionRoutingRuleInternal"]: RegisteredConvexFunction.register({ ...definitions["deleteAttentionRoutingRuleInternal"], handler: forward(definitions["deleteAttentionRoutingRuleInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../projectPrimitives.spec")["default"]>;
