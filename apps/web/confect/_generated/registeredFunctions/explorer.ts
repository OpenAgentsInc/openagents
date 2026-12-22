import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../explorer.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../explorer.spec")["default"]>(databaseSchema, groupLayer);

export default {
["upsertEnvelopeInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertEnvelopeInternal"], handler: forward(definitions["upsertEnvelopeInternal"].handler) }),
["getByAnchorInternal"]: RegisteredConvexFunction.register({ ...definitions["getByAnchorInternal"], handler: forward(definitions["getByAnchorInternal"].handler) }),
["getPublicTransactionInternal"]: RegisteredConvexFunction.register({ ...definitions["getPublicTransactionInternal"], handler: forward(definitions["getPublicTransactionInternal"].handler) }),
["listPublicTransactionsInternal"]: RegisteredConvexFunction.register({ ...definitions["listPublicTransactionsInternal"], handler: forward(definitions["listPublicTransactionsInternal"].handler) }),
["listRollupsInternal"]: RegisteredConvexFunction.register({ ...definitions["listRollupsInternal"], handler: forward(definitions["listRollupsInternal"].handler) }),
["resolveActorInternal"]: RegisteredConvexFunction.register({ ...definitions["resolveActorInternal"], handler: forward(definitions["resolveActorInternal"].handler) }),
["listActorsInternal"]: RegisteredConvexFunction.register({ ...definitions["listActorsInternal"], handler: forward(definitions["listActorsInternal"].handler) }),
["upsertActorInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertActorInternal"], handler: forward(definitions["upsertActorInternal"].handler) }),
["getArtifactLegsInternal"]: RegisteredConvexFunction.register({ ...definitions["getArtifactLegsInternal"], handler: forward(definitions["getArtifactLegsInternal"].handler) }),
["listOwnerSealedMetaInternal"]: RegisteredConvexFunction.register({ ...definitions["listOwnerSealedMetaInternal"], handler: forward(definitions["listOwnerSealedMetaInternal"].handler) }),
["getSealedMetaByTxIdInternal"]: RegisteredConvexFunction.register({ ...definitions["getSealedMetaByTxIdInternal"], handler: forward(definitions["getSealedMetaByTxIdInternal"].handler) }),
["listRoyaltyLedgersInternal"]: RegisteredConvexFunction.register({ ...definitions["listRoyaltyLedgersInternal"], handler: forward(definitions["listRoyaltyLedgersInternal"].handler) }),
["upsertRoyaltyLedgerInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertRoyaltyLedgerInternal"], handler: forward(definitions["upsertRoyaltyLedgerInternal"].handler) }),
["getIngestionCursorInternal"]: RegisteredConvexFunction.register({ ...definitions["getIngestionCursorInternal"], handler: forward(definitions["getIngestionCursorInternal"].handler) }),
["advanceIngestionCursorInternal"]: RegisteredConvexFunction.register({ ...definitions["advanceIngestionCursorInternal"], handler: forward(definitions["advanceIngestionCursorInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../explorer.spec")["default"]>;
