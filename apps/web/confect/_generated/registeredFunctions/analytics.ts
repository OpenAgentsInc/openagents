import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../analytics.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../analytics.spec")["default"]>(databaseSchema, groupLayer);

export default {
["exportCompletedTurnsInternal"]: RegisteredConvexFunction.register({ ...definitions["exportCompletedTurnsInternal"], handler: forward(definitions["exportCompletedTurnsInternal"].handler) }),
["exportDesktopAuditInternal"]: RegisteredConvexFunction.register({ ...definitions["exportDesktopAuditInternal"], handler: forward(definitions["exportDesktopAuditInternal"].handler) }),
["tableCountsInternal"]: RegisteredConvexFunction.register({ ...definitions["tableCountsInternal"], handler: forward(definitions["tableCountsInternal"].handler) }),
["backfillConversationInternal"]: RegisteredConvexFunction.register({ ...definitions["backfillConversationInternal"], handler: forward(definitions["backfillConversationInternal"].handler) }),
["backfillTurnEventInternal"]: RegisteredConvexFunction.register({ ...definitions["backfillTurnEventInternal"], handler: forward(definitions["backfillTurnEventInternal"].handler) }),
["backfillTurnInternal"]: RegisteredConvexFunction.register({ ...definitions["backfillTurnInternal"], handler: forward(definitions["backfillTurnInternal"].handler) }),
["backfillEnvironmentInternal"]: RegisteredConvexFunction.register({ ...definitions["backfillEnvironmentInternal"], handler: forward(definitions["backfillEnvironmentInternal"].handler) }),
["backfillGitHubConnectionInternal"]: RegisteredConvexFunction.register({ ...definitions["backfillGitHubConnectionInternal"], handler: forward(definitions["backfillGitHubConnectionInternal"].handler) }),
["backfillDesktopHostInternal"]: RegisteredConvexFunction.register({ ...definitions["backfillDesktopHostInternal"], handler: forward(definitions["backfillDesktopHostInternal"].handler) }),
["backfillDesktopGrantInternal"]: RegisteredConvexFunction.register({ ...definitions["backfillDesktopGrantInternal"], handler: forward(definitions["backfillDesktopGrantInternal"].handler) }),
["backfillDesktopExecInternal"]: RegisteredConvexFunction.register({ ...definitions["backfillDesktopExecInternal"], handler: forward(definitions["backfillDesktopExecInternal"].handler) }),
["backfillDesktopAuditInternal"]: RegisteredConvexFunction.register({ ...definitions["backfillDesktopAuditInternal"], handler: forward(definitions["backfillDesktopAuditInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../analytics.spec")["default"]>;
