import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../briefings.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../briefings.spec")["default"]>(databaseSchema, groupLayer);

export default {
["listSources"]: RegisteredConvexFunction.register({ ...definitions["listSources"], handler: forward(definitions["listSources"].handler) }),
["upsertSource"]: RegisteredConvexFunction.register({ ...definitions["upsertSource"], handler: forward(definitions["upsertSource"].handler) }),
["removeSource"]: RegisteredConvexFunction.register({ ...definitions["removeSource"], handler: forward(definitions["removeSource"].handler) }),
["muteTopic"]: RegisteredConvexFunction.register({ ...definitions["muteTopic"], handler: forward(definitions["muteTopic"].handler) }),
["listItems"]: RegisteredConvexFunction.register({ ...definitions["listItems"], handler: forward(definitions["listItems"].handler) }),
["upsertItemByDedupeKey"]: RegisteredConvexFunction.register({ ...definitions["upsertItemByDedupeKey"], handler: forward(definitions["upsertItemByDedupeKey"].handler) }),
["updateItemStatus"]: RegisteredConvexFunction.register({ ...definitions["updateItemStatus"], handler: forward(definitions["updateItemStatus"].handler) }),
["listSourcesInternal"]: RegisteredConvexFunction.register({ ...definitions["listSourcesInternal"], handler: forward(definitions["listSourcesInternal"].handler) }),
["upsertSourceInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertSourceInternal"], handler: forward(definitions["upsertSourceInternal"].handler) }),
["removeSourceInternal"]: RegisteredConvexFunction.register({ ...definitions["removeSourceInternal"], handler: forward(definitions["removeSourceInternal"].handler) }),
["muteTopicInternal"]: RegisteredConvexFunction.register({ ...definitions["muteTopicInternal"], handler: forward(definitions["muteTopicInternal"].handler) }),
["touchSourceLastRunInternal"]: RegisteredConvexFunction.register({ ...definitions["touchSourceLastRunInternal"], handler: forward(definitions["touchSourceLastRunInternal"].handler) }),
["listItemsInternal"]: RegisteredConvexFunction.register({ ...definitions["listItemsInternal"], handler: forward(definitions["listItemsInternal"].handler) }),
["upsertItemByDedupeKeyInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertItemByDedupeKeyInternal"], handler: forward(definitions["upsertItemByDedupeKeyInternal"].handler) }),
["updateItemStatusInternal"]: RegisteredConvexFunction.register({ ...definitions["updateItemStatusInternal"], handler: forward(definitions["updateItemStatusInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../briefings.spec")["default"]>;
