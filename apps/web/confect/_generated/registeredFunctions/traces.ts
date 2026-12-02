import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../traces.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../traces.spec")["default"]>(databaseSchema, groupLayer);

export default {
["listTraces"]: RegisteredConvexFunction.register({ ...definitions["listTraces"], handler: forward(definitions["listTraces"].handler) }),
["getTrace"]: RegisteredConvexFunction.register({ ...definitions["getTrace"], handler: forward(definitions["getTrace"].handler) }),
["upsertTraceInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertTraceInternal"], handler: forward(definitions["upsertTraceInternal"].handler) }),
["checkDigestsInternal"]: RegisteredConvexFunction.register({ ...definitions["checkDigestsInternal"], handler: forward(definitions["checkDigestsInternal"].handler) }),
["listTracesInternal"]: RegisteredConvexFunction.register({ ...definitions["listTracesInternal"], handler: forward(definitions["listTracesInternal"].handler) }),
["getTraceInternal"]: RegisteredConvexFunction.register({ ...definitions["getTraceInternal"], handler: forward(definitions["getTraceInternal"].handler) }),
["deleteTraceInternal"]: RegisteredConvexFunction.register({ ...definitions["deleteTraceInternal"], handler: forward(definitions["deleteTraceInternal"].handler) }),
["generateTraceUploadUrlInternal"]: RegisteredConvexFunction.register({ ...definitions["generateTraceUploadUrlInternal"], handler: forward(definitions["generateTraceUploadUrlInternal"].handler) }),
["getTraceBlobUrlInternal"]: RegisteredConvexFunction.register({ ...definitions["getTraceBlobUrlInternal"], handler: forward(definitions["getTraceBlobUrlInternal"].handler) }),
["startChunkUploadInternal"]: RegisteredConvexFunction.register({ ...definitions["startChunkUploadInternal"], handler: forward(definitions["startChunkUploadInternal"].handler) }),
["putUploadChunkInternal"]: RegisteredConvexFunction.register({ ...definitions["putUploadChunkInternal"], handler: forward(definitions["putUploadChunkInternal"].handler) }),
["getChunkUploadInternal"]: RegisteredConvexFunction.register({ ...definitions["getChunkUploadInternal"], handler: forward(definitions["getChunkUploadInternal"].handler) }),
["cleanupChunkUploadInternal"]: RegisteredConvexFunction.register({ ...definitions["cleanupChunkUploadInternal"], handler: forward(definitions["cleanupChunkUploadInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../traces.spec")["default"]>;
