import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../mesh.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../mesh.spec")["default"]>(databaseSchema, groupLayer);

export default {
["getEarnPreferencesInternal"]: RegisteredConvexFunction.register({ ...definitions["getEarnPreferencesInternal"], handler: forward(definitions["getEarnPreferencesInternal"].handler) }),
["upsertEarnPreferencesInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertEarnPreferencesInternal"], handler: forward(definitions["upsertEarnPreferencesInternal"].handler) }),
["listApiKeysByAccountInternal"]: RegisteredConvexFunction.register({ ...definitions["listApiKeysByAccountInternal"], handler: forward(definitions["listApiKeysByAccountInternal"].handler) }),
["getApiKeyByHashInternal"]: RegisteredConvexFunction.register({ ...definitions["getApiKeyByHashInternal"], handler: forward(definitions["getApiKeyByHashInternal"].handler) }),
["getApiKeyByIdInternal"]: RegisteredConvexFunction.register({ ...definitions["getApiKeyByIdInternal"], handler: forward(definitions["getApiKeyByIdInternal"].handler) }),
["createApiKeyInternal"]: RegisteredConvexFunction.register({ ...definitions["createApiKeyInternal"], handler: forward(definitions["createApiKeyInternal"].handler) }),
["updateApiKeyInternal"]: RegisteredConvexFunction.register({ ...definitions["updateApiKeyInternal"], handler: forward(definitions["updateApiKeyInternal"].handler) }),
["revokeApiKeyInternal"]: RegisteredConvexFunction.register({ ...definitions["revokeApiKeyInternal"], handler: forward(definitions["revokeApiKeyInternal"].handler) }),
["touchApiKeyLastUsedInternal"]: RegisteredConvexFunction.register({ ...definitions["touchApiKeyLastUsedInternal"], handler: forward(definitions["touchApiKeyLastUsedInternal"].handler) }),
["listForgeJobsByAccountInternal"]: RegisteredConvexFunction.register({ ...definitions["listForgeJobsByAccountInternal"], handler: forward(definitions["listForgeJobsByAccountInternal"].handler) }),
["getForgeJobByIdInternal"]: RegisteredConvexFunction.register({ ...definitions["getForgeJobByIdInternal"], handler: forward(definitions["getForgeJobByIdInternal"].handler) }),
["createForgeJobInternal"]: RegisteredConvexFunction.register({ ...definitions["createForgeJobInternal"], handler: forward(definitions["createForgeJobInternal"].handler) }),
["updateForgeJobInternal"]: RegisteredConvexFunction.register({ ...definitions["updateForgeJobInternal"], handler: forward(definitions["updateForgeJobInternal"].handler) }),
["settleSwarmTurnAtomicInternal"]: RegisteredConvexFunction.register({ ...definitions["settleSwarmTurnAtomicInternal"], handler: forward(definitions["settleSwarmTurnAtomicInternal"].handler) }),
["getSwarmWithheldCountInternal"]: RegisteredConvexFunction.register({ ...definitions["getSwarmWithheldCountInternal"], handler: forward(definitions["getSwarmWithheldCountInternal"].handler) }),
["upsertSwarmPylonInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertSwarmPylonInternal"], handler: forward(definitions["upsertSwarmPylonInternal"].handler) }),
["removeSwarmPylonInternal"]: RegisteredConvexFunction.register({ ...definitions["removeSwarmPylonInternal"], handler: forward(definitions["removeSwarmPylonInternal"].handler) }),
["recordSwarmCacheAffinityInternal"]: RegisteredConvexFunction.register({ ...definitions["recordSwarmCacheAffinityInternal"], handler: forward(definitions["recordSwarmCacheAffinityInternal"].handler) }),
["listActiveSwarmPylonsInternal"]: RegisteredConvexFunction.register({ ...definitions["listActiveSwarmPylonsInternal"], handler: forward(definitions["listActiveSwarmPylonsInternal"].handler) }),
["upsertPlaygroundCheckpointInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertPlaygroundCheckpointInternal"], handler: forward(definitions["upsertPlaygroundCheckpointInternal"].handler) }),
["listPlaygroundCheckpointsByOrgInternal"]: RegisteredConvexFunction.register({ ...definitions["listPlaygroundCheckpointsByOrgInternal"], handler: forward(definitions["listPlaygroundCheckpointsByOrgInternal"].handler) }),
["getPlaygroundCheckpointInternal"]: RegisteredConvexFunction.register({ ...definitions["getPlaygroundCheckpointInternal"], handler: forward(definitions["getPlaygroundCheckpointInternal"].handler) }),
["createRolloutBudgetGrantInternal"]: RegisteredConvexFunction.register({ ...definitions["createRolloutBudgetGrantInternal"], handler: forward(definitions["createRolloutBudgetGrantInternal"].handler) }),
["consumeRolloutBudgetGrantInternal"]: RegisteredConvexFunction.register({ ...definitions["consumeRolloutBudgetGrantInternal"], handler: forward(definitions["consumeRolloutBudgetGrantInternal"].handler) }),
["createRolloutLeaseInternal"]: RegisteredConvexFunction.register({ ...definitions["createRolloutLeaseInternal"], handler: forward(definitions["createRolloutLeaseInternal"].handler) }),
["getRolloutLeaseInternal"]: RegisteredConvexFunction.register({ ...definitions["getRolloutLeaseInternal"], handler: forward(definitions["getRolloutLeaseInternal"].handler) }),
["finalizeRolloutSubmissionInternal"]: RegisteredConvexFunction.register({ ...definitions["finalizeRolloutSubmissionInternal"], handler: forward(definitions["finalizeRolloutSubmissionInternal"].handler) }),
["listRolloutShardManifestsInternal"]: RegisteredConvexFunction.register({ ...definitions["listRolloutShardManifestsInternal"], handler: forward(definitions["listRolloutShardManifestsInternal"].handler) }),
["getFleetTcoWakeupStateInternal"]: RegisteredConvexFunction.register({ ...definitions["getFleetTcoWakeupStateInternal"], handler: forward(definitions["getFleetTcoWakeupStateInternal"].handler) }),
["saveFleetTcoWakeupStateInternal"]: RegisteredConvexFunction.register({ ...definitions["saveFleetTcoWakeupStateInternal"], handler: forward(definitions["saveFleetTcoWakeupStateInternal"].handler) }),
["upsertFleetBackendHealthBatchInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertFleetBackendHealthBatchInternal"], handler: forward(definitions["upsertFleetBackendHealthBatchInternal"].handler) }),
["listFleetBackendHealthInternal"]: RegisteredConvexFunction.register({ ...definitions["listFleetBackendHealthInternal"], handler: forward(definitions["listFleetBackendHealthInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../mesh.spec")["default"]>;
