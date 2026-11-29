import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../events.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../events.spec")["default"]>(databaseSchema, groupLayer);

export default {
["generateUploadUrl"]: RegisteredConvexFunction.register({ ...definitions["generateUploadUrl"], handler: forward(definitions["generateUploadUrl"].handler) }),
["getBlobUrl"]: RegisteredConvexFunction.register({ ...definitions["getBlobUrl"], handler: forward(definitions["getBlobUrl"].handler) }),
["appendEvent"]: RegisteredConvexFunction.register({ ...definitions["appendEvent"], handler: forward(definitions["appendEvent"].handler) }),
["listEvents"]: RegisteredConvexFunction.register({ ...definitions["listEvents"], handler: forward(definitions["listEvents"].handler) }),
["appendStreamDelta"]: RegisteredConvexFunction.register({ ...definitions["appendStreamDelta"], handler: forward(definitions["appendStreamDelta"].handler) }),
["listStreamDeltas"]: RegisteredConvexFunction.register({ ...definitions["listStreamDeltas"], handler: forward(definitions["listStreamDeltas"].handler) }),
["compactStreamDeltas"]: RegisteredConvexFunction.register({ ...definitions["compactStreamDeltas"], handler: forward(definitions["compactStreamDeltas"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../events.spec")["default"]>;
