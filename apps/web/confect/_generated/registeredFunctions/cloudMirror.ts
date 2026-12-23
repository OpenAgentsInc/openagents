import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../cloudMirror.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../cloudMirror.spec")["default"]>(databaseSchema, groupLayer);

export default {
["generateMirrorUploadUrlInternal"]: RegisteredConvexFunction.register({ ...definitions["generateMirrorUploadUrlInternal"], handler: forward(definitions["generateMirrorUploadUrlInternal"].handler) }),
["upsertKeyRingInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertKeyRingInternal"], handler: forward(definitions["upsertKeyRingInternal"].handler) }),
["getKeyRingInternal"]: RegisteredConvexFunction.register({ ...definitions["getKeyRingInternal"], handler: forward(definitions["getKeyRingInternal"].handler) }),
["upsertMirroredSessionInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertMirroredSessionInternal"], handler: forward(definitions["upsertMirroredSessionInternal"].handler) }),
["listMirroredSessionsInternal"]: RegisteredConvexFunction.register({ ...definitions["listMirroredSessionsInternal"], handler: forward(definitions["listMirroredSessionsInternal"].handler) }),
["getMirroredSessionInternal"]: RegisteredConvexFunction.register({ ...definitions["getMirroredSessionInternal"], handler: forward(definitions["getMirroredSessionInternal"].handler) }),
["markContinuedConversationInternal"]: RegisteredConvexFunction.register({ ...definitions["markContinuedConversationInternal"], handler: forward(definitions["markContinuedConversationInternal"].handler) }),
["deleteMirroredSessionInternal"]: RegisteredConvexFunction.register({ ...definitions["deleteMirroredSessionInternal"], handler: forward(definitions["deleteMirroredSessionInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../cloudMirror.spec")["default"]>;
