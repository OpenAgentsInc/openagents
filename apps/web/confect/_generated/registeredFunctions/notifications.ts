import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../notifications.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../notifications.spec")["default"]>(databaseSchema, groupLayer);

export default {
["getSettings"]: RegisteredConvexFunction.register({ ...definitions["getSettings"], handler: forward(definitions["getSettings"].handler) }),
["registerDevice"]: RegisteredConvexFunction.register({ ...definitions["registerDevice"], handler: forward(definitions["registerDevice"].handler) }),
["rotateTokens"]: RegisteredConvexFunction.register({ ...definitions["rotateTokens"], handler: forward(definitions["rotateTokens"].handler) }),
["updatePreferences"]: RegisteredConvexFunction.register({ ...definitions["updatePreferences"], handler: forward(definitions["updatePreferences"].handler) }),
["unregisterDevice"]: RegisteredConvexFunction.register({ ...definitions["unregisterDevice"], handler: forward(definitions["unregisterDevice"].handler) }),
["getSettingsInternal"]: RegisteredConvexFunction.register({ ...definitions["getSettingsInternal"], handler: forward(definitions["getSettingsInternal"].handler) }),
["registerDeviceInternal"]: RegisteredConvexFunction.register({ ...definitions["registerDeviceInternal"], handler: forward(definitions["registerDeviceInternal"].handler) }),
["rotateTokensInternal"]: RegisteredConvexFunction.register({ ...definitions["rotateTokensInternal"], handler: forward(definitions["rotateTokensInternal"].handler) }),
["updatePreferencesInternal"]: RegisteredConvexFunction.register({ ...definitions["updatePreferencesInternal"], handler: forward(definitions["updatePreferencesInternal"].handler) }),
["unregisterDeviceInternal"]: RegisteredConvexFunction.register({ ...definitions["unregisterDeviceInternal"], handler: forward(definitions["unregisterDeviceInternal"].handler) }),
["enqueueStateTransitionInternal"]: RegisteredConvexFunction.register({ ...definitions["enqueueStateTransitionInternal"], handler: forward(definitions["enqueueStateTransitionInternal"].handler) }),
["loadDispatchContextInternal"]: RegisteredConvexFunction.register({ ...definitions["loadDispatchContextInternal"], handler: forward(definitions["loadDispatchContextInternal"].handler) }),
["dispatchNotificationActionInternal"]: RegisteredConvexFunction.register({ ...definitions["dispatchNotificationActionInternal"], handler: forward(definitions["dispatchNotificationActionInternal"].handler) }),
["recordDispatchOutcomeInternal"]: RegisteredConvexFunction.register({ ...definitions["recordDispatchOutcomeInternal"], handler: forward(definitions["recordDispatchOutcomeInternal"].handler) }),
["onDispatchWorkCompleteInternal"]: RegisteredConvexFunction.register({ ...definitions["onDispatchWorkCompleteInternal"], handler: forward(definitions["onDispatchWorkCompleteInternal"].handler) }),
["listDispatchesInternal"]: RegisteredConvexFunction.register({ ...definitions["listDispatchesInternal"], handler: forward(definitions["listDispatchesInternal"].handler) }),
["cleanupStaleDispatchesInternal"]: RegisteredConvexFunction.register({ ...definitions["cleanupStaleDispatchesInternal"], handler: forward(definitions["cleanupStaleDispatchesInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../notifications.spec")["default"]>;
