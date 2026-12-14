import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../maintenance.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../maintenance.spec")["default"]>(databaseSchema, groupLayer);

export default {
["cleanupExpiredSyncOperations"]: RegisteredConvexFunction.register({ ...definitions["cleanupExpiredSyncOperations"], handler: forward(definitions["cleanupExpiredSyncOperations"].handler) }),
["cleanupStaleRevokedSessions"]: RegisteredConvexFunction.register({ ...definitions["cleanupStaleRevokedSessions"], handler: forward(definitions["cleanupStaleRevokedSessions"].handler) }),
["cleanupOrphanedStreamDeltas"]: RegisteredConvexFunction.register({ ...definitions["cleanupOrphanedStreamDeltas"], handler: forward(definitions["cleanupOrphanedStreamDeltas"].handler) }),
["migrateUserFacingIdsToUuids"]: RegisteredConvexFunction.register({ ...definitions["migrateUserFacingIdsToUuids"], handler: forward(definitions["migrateUserFacingIdsToUuids"].handler) }),
["cleanupEmptyDraftConversations"]: RegisteredConvexFunction.register({ ...definitions["cleanupEmptyDraftConversations"], handler: forward(definitions["cleanupEmptyDraftConversations"].handler) }),
["cleanupExpiredWebhookState"]: RegisteredConvexFunction.register({ ...definitions["cleanupExpiredWebhookState"], handler: forward(definitions["cleanupExpiredWebhookState"].handler) }),
["cleanupExpiredMcpCredentials"]: RegisteredConvexFunction.register({ ...definitions["cleanupExpiredMcpCredentials"], handler: forward(definitions["cleanupExpiredMcpCredentials"].handler) }),
["cleanupDuplicateRoutineConversations"]: RegisteredConvexFunction.register({ ...definitions["cleanupDuplicateRoutineConversations"], handler: forward(definitions["cleanupDuplicateRoutineConversations"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../maintenance.spec")["default"]>;
