import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../platformApi.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../platformApi.spec")["default"]>(databaseSchema, groupLayer);

export default {
["upsertWorkspaceFileInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertWorkspaceFileInternal"], handler: forward(definitions["upsertWorkspaceFileInternal"].handler) }),
["getWorkspaceFileInternal"]: RegisteredConvexFunction.register({ ...definitions["getWorkspaceFileInternal"], handler: forward(definitions["getWorkspaceFileInternal"].handler) }),
["listWorkspaceFilesInternal"]: RegisteredConvexFunction.register({ ...definitions["listWorkspaceFilesInternal"], handler: forward(definitions["listWorkspaceFilesInternal"].handler) }),
["deleteWorkspaceFileInternal"]: RegisteredConvexFunction.register({ ...definitions["deleteWorkspaceFileInternal"], handler: forward(definitions["deleteWorkspaceFileInternal"].handler) }),
["upsertSkillWithVersionInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertSkillWithVersionInternal"], handler: forward(definitions["upsertSkillWithVersionInternal"].handler) }),
["listSkillsByOwnerInternal"]: RegisteredConvexFunction.register({ ...definitions["listSkillsByOwnerInternal"], handler: forward(definitions["listSkillsByOwnerInternal"].handler) }),
["listSkillVersionsInternal"]: RegisteredConvexFunction.register({ ...definitions["listSkillVersionsInternal"], handler: forward(definitions["listSkillVersionsInternal"].handler) }),
["createInferenceBatchInternal"]: RegisteredConvexFunction.register({ ...definitions["createInferenceBatchInternal"], handler: forward(definitions["createInferenceBatchInternal"].handler) }),
["settleInferenceBatchItemInternal"]: RegisteredConvexFunction.register({ ...definitions["settleInferenceBatchItemInternal"], handler: forward(definitions["settleInferenceBatchItemInternal"].handler) }),
["getInferenceBatchInternal"]: RegisteredConvexFunction.register({ ...definitions["getInferenceBatchInternal"], handler: forward(definitions["getInferenceBatchInternal"].handler) }),
["listInferenceBatchItemsInternal"]: RegisteredConvexFunction.register({ ...definitions["listInferenceBatchItemsInternal"], handler: forward(definitions["listInferenceBatchItemsInternal"].handler) }),
["upsertUserProfileInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertUserProfileInternal"], handler: forward(definitions["upsertUserProfileInternal"].handler) }),
["getUserProfileInternal"]: RegisteredConvexFunction.register({ ...definitions["getUserProfileInternal"], handler: forward(definitions["getUserProfileInternal"].handler) }),
["upsertDeploymentInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertDeploymentInternal"], handler: forward(definitions["upsertDeploymentInternal"].handler) }),
["recordDeploymentRunInternal"]: RegisteredConvexFunction.register({ ...definitions["recordDeploymentRunInternal"], handler: forward(definitions["recordDeploymentRunInternal"].handler) }),
["listDeploymentRunsInternal"]: RegisteredConvexFunction.register({ ...definitions["listDeploymentRunsInternal"], handler: forward(definitions["listDeploymentRunsInternal"].handler) }),
["upsertWebhookEndpointInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertWebhookEndpointInternal"], handler: forward(definitions["upsertWebhookEndpointInternal"].handler) }),
["listWebhookEndpointsMetadataInternal"]: RegisteredConvexFunction.register({ ...definitions["listWebhookEndpointsMetadataInternal"], handler: forward(definitions["listWebhookEndpointsMetadataInternal"].handler) }),
["getWebhookEndpointSecretInternal"]: RegisteredConvexFunction.register({ ...definitions["getWebhookEndpointSecretInternal"], handler: forward(definitions["getWebhookEndpointSecretInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../platformApi.spec")["default"]>;
