import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../snapshots.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../snapshots.spec")["default"]>(databaseSchema, groupLayer);

export default {
["getSessionSnapshot"]: RegisteredConvexFunction.register({ ...definitions["getSessionSnapshot"], handler: forward(definitions["getSessionSnapshot"].handler) }),
["ensureConversationInternal"]: RegisteredConvexFunction.register({ ...definitions["ensureConversationInternal"], handler: forward(definitions["ensureConversationInternal"].handler) }),
["listConversationsInternal"]: RegisteredConvexFunction.register({ ...definitions["listConversationsInternal"], handler: forward(definitions["listConversationsInternal"].handler) }),
["getConversationInternal"]: RegisteredConvexFunction.register({ ...definitions["getConversationInternal"], handler: forward(definitions["getConversationInternal"].handler) }),
["updateConversationMetaInternal"]: RegisteredConvexFunction.register({ ...definitions["updateConversationMetaInternal"], handler: forward(definitions["updateConversationMetaInternal"].handler) }),
["appendEventInternal"]: RegisteredConvexFunction.register({ ...definitions["appendEventInternal"], handler: forward(definitions["appendEventInternal"].handler) }),
["listEventsInternal"]: RegisteredConvexFunction.register({ ...definitions["listEventsInternal"], handler: forward(definitions["listEventsInternal"].handler) }),
["applySyncInternal"]: RegisteredConvexFunction.register({ ...definitions["applySyncInternal"], handler: forward(definitions["applySyncInternal"].handler) }),
["recordTurnStartInternal"]: RegisteredConvexFunction.register({ ...definitions["recordTurnStartInternal"], handler: forward(definitions["recordTurnStartInternal"].handler) }),
["markTurnStopRequestedInternal"]: RegisteredConvexFunction.register({ ...definitions["markTurnStopRequestedInternal"], handler: forward(definitions["markTurnStopRequestedInternal"].handler) }),
["saveTurnCheckpointInternal"]: RegisteredConvexFunction.register({ ...definitions["saveTurnCheckpointInternal"], handler: forward(definitions["saveTurnCheckpointInternal"].handler) }),
["updateTurnStateInternal"]: RegisteredConvexFunction.register({ ...definitions["updateTurnStateInternal"], handler: forward(definitions["updateTurnStateInternal"].handler) }),
["getTurnInternal"]: RegisteredConvexFunction.register({ ...definitions["getTurnInternal"], handler: forward(definitions["getTurnInternal"].handler) }),
["getLatestTurnInternal"]: RegisteredConvexFunction.register({ ...definitions["getLatestTurnInternal"], handler: forward(definitions["getLatestTurnInternal"].handler) }),
["listTurnsInternal"]: RegisteredConvexFunction.register({ ...definitions["listTurnsInternal"], handler: forward(definitions["listTurnsInternal"].handler) }),
["saveTurnGitCheckpointInternal"]: RegisteredConvexFunction.register({ ...definitions["saveTurnGitCheckpointInternal"], handler: forward(definitions["saveTurnGitCheckpointInternal"].handler) }),
["rewindConversationInternal"]: RegisteredConvexFunction.register({ ...definitions["rewindConversationInternal"], handler: forward(definitions["rewindConversationInternal"].handler) }),
["pruneEmptyShadowConversationInternal"]: RegisteredConvexFunction.register({ ...definitions["pruneEmptyShadowConversationInternal"], handler: forward(definitions["pruneEmptyShadowConversationInternal"].handler) }),
["listEnvironmentsInternal"]: RegisteredConvexFunction.register({ ...definitions["listEnvironmentsInternal"], handler: forward(definitions["listEnvironmentsInternal"].handler) }),
["getEnvironmentInternal"]: RegisteredConvexFunction.register({ ...definitions["getEnvironmentInternal"], handler: forward(definitions["getEnvironmentInternal"].handler) }),
["upsertEnvironmentInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertEnvironmentInternal"], handler: forward(definitions["upsertEnvironmentInternal"].handler) }),
["removeEnvironmentInternal"]: RegisteredConvexFunction.register({ ...definitions["removeEnvironmentInternal"], handler: forward(definitions["removeEnvironmentInternal"].handler) }),
["getGitHubStatusInternal"]: RegisteredConvexFunction.register({ ...definitions["getGitHubStatusInternal"], handler: forward(definitions["getGitHubStatusInternal"].handler) }),
["disconnectGitHubInternal"]: RegisteredConvexFunction.register({ ...definitions["disconnectGitHubInternal"], handler: forward(definitions["disconnectGitHubInternal"].handler) }),
["registerDesktopHostInternal"]: RegisteredConvexFunction.register({ ...definitions["registerDesktopHostInternal"], handler: forward(definitions["registerDesktopHostInternal"].handler) }),
["heartbeatDesktopHostInternal"]: RegisteredConvexFunction.register({ ...definitions["heartbeatDesktopHostInternal"], handler: forward(definitions["heartbeatDesktopHostInternal"].handler) }),
["issueDesktopGrantInternal"]: RegisteredConvexFunction.register({ ...definitions["issueDesktopGrantInternal"], handler: forward(definitions["issueDesktopGrantInternal"].handler) }),
["revokeDesktopHostInternal"]: RegisteredConvexFunction.register({ ...definitions["revokeDesktopHostInternal"], handler: forward(definitions["revokeDesktopHostInternal"].handler) }),
["listDesktopHostsInternal"]: RegisteredConvexFunction.register({ ...definitions["listDesktopHostsInternal"], handler: forward(definitions["listDesktopHostsInternal"].handler) }),
["claimNextDesktopExecInternal"]: RegisteredConvexFunction.register({ ...definitions["claimNextDesktopExecInternal"], handler: forward(definitions["claimNextDesktopExecInternal"].handler) }),
["enqueueDesktopExecOpInternal"]: RegisteredConvexFunction.register({ ...definitions["enqueueDesktopExecOpInternal"], handler: forward(definitions["enqueueDesktopExecOpInternal"].handler) }),
["completeDesktopExecOpInternal"]: RegisteredConvexFunction.register({ ...definitions["completeDesktopExecOpInternal"], handler: forward(definitions["completeDesktopExecOpInternal"].handler) }),
["getDesktopExecOpInternal"]: RegisteredConvexFunction.register({ ...definitions["getDesktopExecOpInternal"], handler: forward(definitions["getDesktopExecOpInternal"].handler) }),
["enqueueDesktopControlInternal"]: RegisteredConvexFunction.register({ ...definitions["enqueueDesktopControlInternal"], handler: forward(definitions["enqueueDesktopControlInternal"].handler) }),
["completeDesktopControlInternal"]: RegisteredConvexFunction.register({ ...definitions["completeDesktopControlInternal"], handler: forward(definitions["completeDesktopControlInternal"].handler) }),
["getDesktopControlInternal"]: RegisteredConvexFunction.register({ ...definitions["getDesktopControlInternal"], handler: forward(definitions["getDesktopControlInternal"].handler) }),
["listDesktopControlAuditInternal"]: RegisteredConvexFunction.register({ ...definitions["listDesktopControlAuditInternal"], handler: forward(definitions["listDesktopControlAuditInternal"].handler) }),
["completeDesktopExecInternal"]: RegisteredConvexFunction.register({ ...definitions["completeDesktopExecInternal"], handler: forward(definitions["completeDesktopExecInternal"].handler) }),
["enqueueDesktopExecInternal"]: RegisteredConvexFunction.register({ ...definitions["enqueueDesktopExecInternal"], handler: forward(definitions["enqueueDesktopExecInternal"].handler) }),
["getDesktopExecInternal"]: RegisteredConvexFunction.register({ ...definitions["getDesktopExecInternal"], handler: forward(definitions["getDesktopExecInternal"].handler) }),
["timeoutDesktopExecInternal"]: RegisteredConvexFunction.register({ ...definitions["timeoutDesktopExecInternal"], handler: forward(definitions["timeoutDesktopExecInternal"].handler) }),
["recordDesktopAuditInternal"]: RegisteredConvexFunction.register({ ...definitions["recordDesktopAuditInternal"], handler: forward(definitions["recordDesktopAuditInternal"].handler) }),
["resolveConversationTenantInternal"]: RegisteredConvexFunction.register({ ...definitions["resolveConversationTenantInternal"], handler: forward(definitions["resolveConversationTenantInternal"].handler) }),
["importEventsBatchInternal"]: RegisteredConvexFunction.register({ ...definitions["importEventsBatchInternal"], handler: forward(definitions["importEventsBatchInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../snapshots.spec")["default"]>;
