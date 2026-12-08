import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../contextStores.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../contextStores.spec")["default"]>(databaseSchema, groupLayer);

export default {
["upsertMemoryStoreInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertMemoryStoreInternal"], handler: forward(definitions["upsertMemoryStoreInternal"].handler) }),
["archiveMemoryStoreInternal"]: RegisteredConvexFunction.register({ ...definitions["archiveMemoryStoreInternal"], handler: forward(definitions["archiveMemoryStoreInternal"].handler) }),
["listMemoryStoresByOwnerInternal"]: RegisteredConvexFunction.register({ ...definitions["listMemoryStoresByOwnerInternal"], handler: forward(definitions["listMemoryStoresByOwnerInternal"].handler) }),
["writeMemoryStoreEntryInternal"]: RegisteredConvexFunction.register({ ...definitions["writeMemoryStoreEntryInternal"], handler: forward(definitions["writeMemoryStoreEntryInternal"].handler) }),
["deleteMemoryStoreEntryInternal"]: RegisteredConvexFunction.register({ ...definitions["deleteMemoryStoreEntryInternal"], handler: forward(definitions["deleteMemoryStoreEntryInternal"].handler) }),
["redactMemoryVersionInternal"]: RegisteredConvexFunction.register({ ...definitions["redactMemoryVersionInternal"], handler: forward(definitions["redactMemoryVersionInternal"].handler) }),
["listMemoryStoreEntriesInternal"]: RegisteredConvexFunction.register({ ...definitions["listMemoryStoreEntriesInternal"], handler: forward(definitions["listMemoryStoreEntriesInternal"].handler) }),
["listMemoryStoreVersionsInternal"]: RegisteredConvexFunction.register({ ...definitions["listMemoryStoreVersionsInternal"], handler: forward(definitions["listMemoryStoreVersionsInternal"].handler) }),
["upsertContextChunkInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertContextChunkInternal"], handler: forward(definitions["upsertContextChunkInternal"].handler) }),
["searchContextChunksInternal"]: RegisteredConvexFunction.register({ ...definitions["searchContextChunksInternal"], handler: forward(definitions["searchContextChunksInternal"].handler) }),
["listContextChunksInternal"]: RegisteredConvexFunction.register({ ...definitions["listContextChunksInternal"], handler: forward(definitions["listContextChunksInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../contextStores.spec")["default"]>;
