import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../audioTranscripts.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../audioTranscripts.spec")["default"]>(databaseSchema, groupLayer);

export default {
["upsertAudioTranscriptInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertAudioTranscriptInternal"], handler: forward(definitions["upsertAudioTranscriptInternal"].handler) }),
["listAudioTranscriptsByAccountInternal"]: RegisteredConvexFunction.register({ ...definitions["listAudioTranscriptsByAccountInternal"], handler: forward(definitions["listAudioTranscriptsByAccountInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../audioTranscripts.spec")["default"]>;
