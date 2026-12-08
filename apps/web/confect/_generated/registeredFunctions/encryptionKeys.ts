import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../encryptionKeys.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../encryptionKeys.spec")["default"]>(databaseSchema, groupLayer);

export default {
["getActiveTenantKeyInternal"]: RegisteredConvexFunction.register({ ...definitions["getActiveTenantKeyInternal"], handler: forward(definitions["getActiveTenantKeyInternal"].handler) }),
["getTenantKeyByEpochInternal"]: RegisteredConvexFunction.register({ ...definitions["getTenantKeyByEpochInternal"], handler: forward(definitions["getTenantKeyByEpochInternal"].handler) }),
["listTenantKeysInternal"]: RegisteredConvexFunction.register({ ...definitions["listTenantKeysInternal"], handler: forward(definitions["listTenantKeysInternal"].handler) }),
["listKeysNeedingRekeyInternal"]: RegisteredConvexFunction.register({ ...definitions["listKeysNeedingRekeyInternal"], handler: forward(definitions["listKeysNeedingRekeyInternal"].handler) }),
["upsertTenantKeyInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertTenantKeyInternal"], handler: forward(definitions["upsertTenantKeyInternal"].handler) }),
["rotateTenantKeyInternal"]: RegisteredConvexFunction.register({ ...definitions["rotateTenantKeyInternal"], handler: forward(definitions["rotateTenantKeyInternal"].handler) }),
["rekeyWrappedDekInternal"]: RegisteredConvexFunction.register({ ...definitions["rekeyWrappedDekInternal"], handler: forward(definitions["rekeyWrappedDekInternal"].handler) }),
["getTeamCmkConfigInternal"]: RegisteredConvexFunction.register({ ...definitions["getTeamCmkConfigInternal"], handler: forward(definitions["getTeamCmkConfigInternal"].handler) }),
["getCmkConfigByIdInternal"]: RegisteredConvexFunction.register({ ...definitions["getCmkConfigByIdInternal"], handler: forward(definitions["getCmkConfigByIdInternal"].handler) }),
["upsertCmkConfigInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertCmkConfigInternal"], handler: forward(definitions["upsertCmkConfigInternal"].handler) }),
["updateCmkConfigStatusInternal"]: RegisteredConvexFunction.register({ ...definitions["updateCmkConfigStatusInternal"], handler: forward(definitions["updateCmkConfigStatusInternal"].handler) }),
["listAccountsForBackfillInternal"]: RegisteredConvexFunction.register({ ...definitions["listAccountsForBackfillInternal"], handler: forward(definitions["listAccountsForBackfillInternal"].handler) }),
["listConversationsPageForBackfillInternal"]: RegisteredConvexFunction.register({ ...definitions["listConversationsPageForBackfillInternal"], handler: forward(definitions["listConversationsPageForBackfillInternal"].handler) }),
["listTurnsPageForBackfillInternal"]: RegisteredConvexFunction.register({ ...definitions["listTurnsPageForBackfillInternal"], handler: forward(definitions["listTurnsPageForBackfillInternal"].handler) }),
["listTurnEventsPageForBackfillInternal"]: RegisteredConvexFunction.register({ ...definitions["listTurnEventsPageForBackfillInternal"], handler: forward(definitions["listTurnEventsPageForBackfillInternal"].handler) }),
["patchConversationBackfillInternal"]: RegisteredConvexFunction.register({ ...definitions["patchConversationBackfillInternal"], handler: forward(definitions["patchConversationBackfillInternal"].handler) }),
["patchTurnsBackfillBatchInternal"]: RegisteredConvexFunction.register({ ...definitions["patchTurnsBackfillBatchInternal"], handler: forward(definitions["patchTurnsBackfillBatchInternal"].handler) }),
["patchTurnEventsBackfillBatchInternal"]: RegisteredConvexFunction.register({ ...definitions["patchTurnEventsBackfillBatchInternal"], handler: forward(definitions["patchTurnEventsBackfillBatchInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../encryptionKeys.spec")["default"]>;
