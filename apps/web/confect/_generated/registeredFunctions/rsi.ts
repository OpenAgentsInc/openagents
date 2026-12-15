import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../rsi.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../rsi.spec")["default"]>(databaseSchema, groupLayer);

export default {
["listRsiLoopsByAccount"]: RegisteredConvexFunction.register({ ...definitions["listRsiLoopsByAccount"], handler: forward(definitions["listRsiLoopsByAccount"].handler) }),
["listRsiLoopsByProject"]: RegisteredConvexFunction.register({ ...definitions["listRsiLoopsByProject"], handler: forward(definitions["listRsiLoopsByProject"].handler) }),
["getRsiLoopByIdOrSlug"]: RegisteredConvexFunction.register({ ...definitions["getRsiLoopByIdOrSlug"], handler: forward(definitions["getRsiLoopByIdOrSlug"].handler) }),
["listRsiPromotionsByLoop"]: RegisteredConvexFunction.register({ ...definitions["listRsiPromotionsByLoop"], handler: forward(definitions["listRsiPromotionsByLoop"].handler) }),
["upsertRsiLoop"]: RegisteredConvexFunction.register({ ...definitions["upsertRsiLoop"], handler: forward(definitions["upsertRsiLoop"].handler) }),
["recordRsiPromotion"]: RegisteredConvexFunction.register({ ...definitions["recordRsiPromotion"], handler: forward(definitions["recordRsiPromotion"].handler) }),
["getRsiLoopInternal"]: RegisteredConvexFunction.register({ ...definitions["getRsiLoopInternal"], handler: forward(definitions["getRsiLoopInternal"].handler) }),
["listRsiLoopsInternal"]: RegisteredConvexFunction.register({ ...definitions["listRsiLoopsInternal"], handler: forward(definitions["listRsiLoopsInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../rsi.spec")["default"]>;
