import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../teamDocs.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../teamDocs.spec")["default"]>(databaseSchema, groupLayer);

export default {
["list"]: RegisteredConvexFunction.register({ ...definitions["list"], handler: forward(definitions["list"].handler) }),
["get"]: RegisteredConvexFunction.register({ ...definitions["get"], handler: forward(definitions["get"].handler) }),
["stepsSince"]: RegisteredConvexFunction.register({ ...definitions["stepsSince"], handler: forward(definitions["stepsSince"].handler) }),
["pushSteps"]: RegisteredConvexFunction.register({ ...definitions["pushSteps"], handler: forward(definitions["pushSteps"].handler) }),
["create"]: RegisteredConvexFunction.register({ ...definitions["create"], handler: forward(definitions["create"].handler) }),
["update"]: RegisteredConvexFunction.register({ ...definitions["update"], handler: forward(definitions["update"].handler) }),
["replaceContent"]: RegisteredConvexFunction.register({ ...definitions["replaceContent"], handler: forward(definitions["replaceContent"].handler) }),
["applyEdit"]: RegisteredConvexFunction.register({ ...definitions["applyEdit"], handler: forward(definitions["applyEdit"].handler) }),
["generateImageUploadUrl"]: RegisteredConvexFunction.register({ ...definitions["generateImageUploadUrl"], handler: forward(definitions["generateImageUploadUrl"].handler) }),
["attachImage"]: RegisteredConvexFunction.register({ ...definitions["attachImage"], handler: forward(definitions["attachImage"].handler) }),
["listInternal"]: RegisteredConvexFunction.register({ ...definitions["listInternal"], handler: forward(definitions["listInternal"].handler) }),
["getInternal"]: RegisteredConvexFunction.register({ ...definitions["getInternal"], handler: forward(definitions["getInternal"].handler) }),
["stepsSinceInternal"]: RegisteredConvexFunction.register({ ...definitions["stepsSinceInternal"], handler: forward(definitions["stepsSinceInternal"].handler) }),
["pushStepsInternal"]: RegisteredConvexFunction.register({ ...definitions["pushStepsInternal"], handler: forward(definitions["pushStepsInternal"].handler) }),
["createInternal"]: RegisteredConvexFunction.register({ ...definitions["createInternal"], handler: forward(definitions["createInternal"].handler) }),
["commitEncryptedStepsInternal"]: RegisteredConvexFunction.register({ ...definitions["commitEncryptedStepsInternal"], handler: forward(definitions["commitEncryptedStepsInternal"].handler) }),
["updateInternal"]: RegisteredConvexFunction.register({ ...definitions["updateInternal"], handler: forward(definitions["updateInternal"].handler) }),
["replaceContentInternal"]: RegisteredConvexFunction.register({ ...definitions["replaceContentInternal"], handler: forward(definitions["replaceContentInternal"].handler) }),
["applyEditInternal"]: RegisteredConvexFunction.register({ ...definitions["applyEditInternal"], handler: forward(definitions["applyEditInternal"].handler) }),
["generateImageUploadUrlInternal"]: RegisteredConvexFunction.register({ ...definitions["generateImageUploadUrlInternal"], handler: forward(definitions["generateImageUploadUrlInternal"].handler) }),
["attachImageInternal"]: RegisteredConvexFunction.register({ ...definitions["attachImageInternal"], handler: forward(definitions["attachImageInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../teamDocs.spec")["default"]>;
