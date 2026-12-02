import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../providerAccounts.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../providerAccounts.spec")["default"]>(databaseSchema, groupLayer);

export default {
["list"]: RegisteredConvexFunction.register({ ...definitions["list"], handler: forward(definitions["list"].handler) }),
["get"]: RegisteredConvexFunction.register({ ...definitions["get"], handler: forward(definitions["get"].handler) }),
["disconnect"]: RegisteredConvexFunction.register({ ...definitions["disconnect"], handler: forward(definitions["disconnect"].handler) }),
["syncLocalDiscovered"]: RegisteredConvexFunction.register({ ...definitions["syncLocalDiscovered"], handler: forward(definitions["syncLocalDiscovered"].handler) }),
["listInternal"]: RegisteredConvexFunction.register({ ...definitions["listInternal"], handler: forward(definitions["listInternal"].handler) }),
["getAccountInternal"]: RegisteredConvexFunction.register({ ...definitions["getAccountInternal"], handler: forward(definitions["getAccountInternal"].handler) }),
["upsertAccountWithSecretInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertAccountWithSecretInternal"], handler: forward(definitions["upsertAccountWithSecretInternal"].handler) }),
["upsertLocalDiscoveredInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertLocalDiscoveredInternal"], handler: forward(definitions["upsertLocalDiscoveredInternal"].handler) }),
["getSecretInternal"]: RegisteredConvexFunction.register({ ...definitions["getSecretInternal"], handler: forward(definitions["getSecretInternal"].handler) }),
["acquireRefreshLockInternal"]: RegisteredConvexFunction.register({ ...definitions["acquireRefreshLockInternal"], handler: forward(definitions["acquireRefreshLockInternal"].handler) }),
["completeRefreshInternal"]: RegisteredConvexFunction.register({ ...definitions["completeRefreshInternal"], handler: forward(definitions["completeRefreshInternal"].handler) }),
["releaseRefreshLockInternal"]: RegisteredConvexFunction.register({ ...definitions["releaseRefreshLockInternal"], handler: forward(definitions["releaseRefreshLockInternal"].handler) }),
["updateAccountMetadataInternal"]: RegisteredConvexFunction.register({ ...definitions["updateAccountMetadataInternal"], handler: forward(definitions["updateAccountMetadataInternal"].handler) }),
["deleteAccountInternal"]: RegisteredConvexFunction.register({ ...definitions["deleteAccountInternal"], handler: forward(definitions["deleteAccountInternal"].handler) }),
["savePendingOAuthInternal"]: RegisteredConvexFunction.register({ ...definitions["savePendingOAuthInternal"], handler: forward(definitions["savePendingOAuthInternal"].handler) }),
["getPendingOAuthInternal"]: RegisteredConvexFunction.register({ ...definitions["getPendingOAuthInternal"], handler: forward(definitions["getPendingOAuthInternal"].handler) }),
["consumePendingOAuthInternal"]: RegisteredConvexFunction.register({ ...definitions["consumePendingOAuthInternal"], handler: forward(definitions["consumePendingOAuthInternal"].handler) }),
["cleanupExpiredPendingOAuthInternal"]: RegisteredConvexFunction.register({ ...definitions["cleanupExpiredPendingOAuthInternal"], handler: forward(definitions["cleanupExpiredPendingOAuthInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../providerAccounts.spec")["default"]>;
