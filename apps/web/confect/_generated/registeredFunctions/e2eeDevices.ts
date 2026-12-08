import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../e2eeDevices.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../e2eeDevices.spec")["default"]>(databaseSchema, groupLayer);

export default {
["registerE2eeDevice"]: RegisteredConvexFunction.register({ ...definitions["registerE2eeDevice"], handler: forward(definitions["registerE2eeDevice"].handler) }),
["approveE2eeDevice"]: RegisteredConvexFunction.register({ ...definitions["approveE2eeDevice"], handler: forward(definitions["approveE2eeDevice"].handler) }),
["revokeE2eeDevice"]: RegisteredConvexFunction.register({ ...definitions["revokeE2eeDevice"], handler: forward(definitions["revokeE2eeDevice"].handler) }),
["listE2eeDevices"]: RegisteredConvexFunction.register({ ...definitions["listE2eeDevices"], handler: forward(definitions["listE2eeDevices"].handler) }),
["getEpochChain"]: RegisteredConvexFunction.register({ ...definitions["getEpochChain"], handler: forward(definitions["getEpochChain"].handler) }),
["getDeviceKeyBundle"]: RegisteredConvexFunction.register({ ...definitions["getDeviceKeyBundle"], handler: forward(definitions["getDeviceKeyBundle"].handler) }),
["uploadDeviceKeyBundle"]: RegisteredConvexFunction.register({ ...definitions["uploadDeviceKeyBundle"], handler: forward(definitions["uploadDeviceKeyBundle"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../e2eeDevices.spec")["default"]>;
