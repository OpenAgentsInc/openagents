import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../projects.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../projects.spec")["default"]>(databaseSchema, groupLayer);

export default {
["list"]: RegisteredConvexFunction.register({ ...definitions["list"], handler: forward(definitions["list"].handler) }),
["get"]: RegisteredConvexFunction.register({ ...definitions["get"], handler: forward(definitions["get"].handler) }),
["getDetails"]: RegisteredConvexFunction.register({ ...definitions["getDetails"], handler: forward(definitions["getDetails"].handler) }),
["matchByRepo"]: RegisteredConvexFunction.register({ ...definitions["matchByRepo"], handler: forward(definitions["matchByRepo"].handler) }),
["upsert"]: RegisteredConvexFunction.register({ ...definitions["upsert"], handler: forward(definitions["upsert"].handler) }),
["setArchived"]: RegisteredConvexFunction.register({ ...definitions["setArchived"], handler: forward(definitions["setArchived"].handler) }),
["remove"]: RegisteredConvexFunction.register({ ...definitions["remove"], handler: forward(definitions["remove"].handler) }),
["listInternal"]: RegisteredConvexFunction.register({ ...definitions["listInternal"], handler: forward(definitions["listInternal"].handler) }),
["getInternal"]: RegisteredConvexFunction.register({ ...definitions["getInternal"], handler: forward(definitions["getInternal"].handler) }),
["upsertInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertInternal"], handler: forward(definitions["upsertInternal"].handler) }),
["setArchivedInternal"]: RegisteredConvexFunction.register({ ...definitions["setArchivedInternal"], handler: forward(definitions["setArchivedInternal"].handler) }),
["removeInternal"]: RegisteredConvexFunction.register({ ...definitions["removeInternal"], handler: forward(definitions["removeInternal"].handler) }),
["listPublicInternal"]: RegisteredConvexFunction.register({ ...definitions["listPublicInternal"], handler: forward(definitions["listPublicInternal"].handler) }),
["getPublicBySlugInternal"]: RegisteredConvexFunction.register({ ...definitions["getPublicBySlugInternal"], handler: forward(definitions["getPublicBySlugInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../projects.spec")["default"]>;
