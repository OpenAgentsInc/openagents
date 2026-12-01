import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../teams.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../teams.spec")["default"]>(databaseSchema, groupLayer);

export default {
["list"]: RegisteredConvexFunction.register({ ...definitions["list"], handler: forward(definitions["list"].handler) }),
["get"]: RegisteredConvexFunction.register({ ...definitions["get"], handler: forward(definitions["get"].handler) }),
["create"]: RegisteredConvexFunction.register({ ...definitions["create"], handler: forward(definitions["create"].handler) }),
["update"]: RegisteredConvexFunction.register({ ...definitions["update"], handler: forward(definitions["update"].handler) }),
["inviteMember"]: RegisteredConvexFunction.register({ ...definitions["inviteMember"], handler: forward(definitions["inviteMember"].handler) }),
["acceptInvitation"]: RegisteredConvexFunction.register({ ...definitions["acceptInvitation"], handler: forward(definitions["acceptInvitation"].handler) }),
["revokeInvitation"]: RegisteredConvexFunction.register({ ...definitions["revokeInvitation"], handler: forward(definitions["revokeInvitation"].handler) }),
["updateMemberRole"]: RegisteredConvexFunction.register({ ...definitions["updateMemberRole"], handler: forward(definitions["updateMemberRole"].handler) }),
["removeMember"]: RegisteredConvexFunction.register({ ...definitions["removeMember"], handler: forward(definitions["removeMember"].handler) }),
["listInternal"]: RegisteredConvexFunction.register({ ...definitions["listInternal"], handler: forward(definitions["listInternal"].handler) }),
["getInternal"]: RegisteredConvexFunction.register({ ...definitions["getInternal"], handler: forward(definitions["getInternal"].handler) }),
["createInternal"]: RegisteredConvexFunction.register({ ...definitions["createInternal"], handler: forward(definitions["createInternal"].handler) }),
["updateInternal"]: RegisteredConvexFunction.register({ ...definitions["updateInternal"], handler: forward(definitions["updateInternal"].handler) }),
["listPublicInternal"]: RegisteredConvexFunction.register({ ...definitions["listPublicInternal"], handler: forward(definitions["listPublicInternal"].handler) }),
["getPublicBySlugInternal"]: RegisteredConvexFunction.register({ ...definitions["getPublicBySlugInternal"], handler: forward(definitions["getPublicBySlugInternal"].handler) }),
["inviteMemberInternal"]: RegisteredConvexFunction.register({ ...definitions["inviteMemberInternal"], handler: forward(definitions["inviteMemberInternal"].handler) }),
["acceptInvitationInternal"]: RegisteredConvexFunction.register({ ...definitions["acceptInvitationInternal"], handler: forward(definitions["acceptInvitationInternal"].handler) }),
["revokeInvitationInternal"]: RegisteredConvexFunction.register({ ...definitions["revokeInvitationInternal"], handler: forward(definitions["revokeInvitationInternal"].handler) }),
["updateMemberRoleInternal"]: RegisteredConvexFunction.register({ ...definitions["updateMemberRoleInternal"], handler: forward(definitions["updateMemberRoleInternal"].handler) }),
["removeMemberInternal"]: RegisteredConvexFunction.register({ ...definitions["removeMemberInternal"], handler: forward(definitions["removeMemberInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../teams.spec")["default"]>;
