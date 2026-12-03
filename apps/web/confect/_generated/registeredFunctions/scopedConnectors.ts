import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../scopedConnectors.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../scopedConnectors.spec")["default"]>(databaseSchema, groupLayer);

export default {
["getConnectionInternal"]: RegisteredConvexFunction.register({ ...definitions["getConnectionInternal"], handler: forward(definitions["getConnectionInternal"].handler) }),
["listConnectionsByOwnerInternal"]: RegisteredConvexFunction.register({ ...definitions["listConnectionsByOwnerInternal"], handler: forward(definitions["listConnectionsByOwnerInternal"].handler) }),
["upsertConnectionInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertConnectionInternal"], handler: forward(definitions["upsertConnectionInternal"].handler) }),
["revokeConnectionCascadeInternal"]: RegisteredConvexFunction.register({ ...definitions["revokeConnectionCascadeInternal"], handler: forward(definitions["revokeConnectionCascadeInternal"].handler) }),
["getMountInternal"]: RegisteredConvexFunction.register({ ...definitions["getMountInternal"], handler: forward(definitions["getMountInternal"].handler) }),
["listMountsByTargetInternal"]: RegisteredConvexFunction.register({ ...definitions["listMountsByTargetInternal"], handler: forward(definitions["listMountsByTargetInternal"].handler) }),
["listMountsByConnectionInternal"]: RegisteredConvexFunction.register({ ...definitions["listMountsByConnectionInternal"], handler: forward(definitions["listMountsByConnectionInternal"].handler) }),
["upsertMountInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertMountInternal"], handler: forward(definitions["upsertMountInternal"].handler) }),
["deleteMountInternal"]: RegisteredConvexFunction.register({ ...definitions["deleteMountInternal"], handler: forward(definitions["deleteMountInternal"].handler) }),
["listProjectOverridesInternal"]: RegisteredConvexFunction.register({ ...definitions["listProjectOverridesInternal"], handler: forward(definitions["listProjectOverridesInternal"].handler) }),
["upsertProjectOverrideInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertProjectOverrideInternal"], handler: forward(definitions["upsertProjectOverrideInternal"].handler) }),
["listSyncedFilesByMountInternal"]: RegisteredConvexFunction.register({ ...definitions["listSyncedFilesByMountInternal"], handler: forward(definitions["listSyncedFilesByMountInternal"].handler) }),
["upsertSyncedFilesBatchInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertSyncedFilesBatchInternal"], handler: forward(definitions["upsertSyncedFilesBatchInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../scopedConnectors.spec")["default"]>;
