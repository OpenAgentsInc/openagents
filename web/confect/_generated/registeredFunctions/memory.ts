import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../memory.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../memory.spec")["default"]>(databaseSchema, groupLayer);

export default {
["rememberFact"]: RegisteredConvexFunction.register({ ...definitions["rememberFact"], handler: forward(definitions["rememberFact"].handler) }),
["reviseFact"]: RegisteredConvexFunction.register({ ...definitions["reviseFact"], handler: forward(definitions["reviseFact"].handler) }),
["forgetFact"]: RegisteredConvexFunction.register({ ...definitions["forgetFact"], handler: forward(definitions["forgetFact"].handler) }),
["searchFacts"]: RegisteredConvexFunction.register({ ...definitions["searchFacts"], handler: forward(definitions["searchFacts"].handler) }),
["verifyMemoryChain"]: RegisteredConvexFunction.register({ ...definitions["verifyMemoryChain"], handler: forward(definitions["verifyMemoryChain"].handler) }),
["rememberFactInternal"]: RegisteredConvexFunction.register({ ...definitions["rememberFactInternal"], handler: forward(definitions["rememberFactInternal"].handler) }),
["reviseFactInternal"]: RegisteredConvexFunction.register({ ...definitions["reviseFactInternal"], handler: forward(definitions["reviseFactInternal"].handler) }),
["forgetFactInternal"]: RegisteredConvexFunction.register({ ...definitions["forgetFactInternal"], handler: forward(definitions["forgetFactInternal"].handler) }),
["searchFactsInternal"]: RegisteredConvexFunction.register({ ...definitions["searchFactsInternal"], handler: forward(definitions["searchFactsInternal"].handler) }),
["verifyMemoryChainInternal"]: RegisteredConvexFunction.register({ ...definitions["verifyMemoryChainInternal"], handler: forward(definitions["verifyMemoryChainInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../memory.spec")["default"]>;
