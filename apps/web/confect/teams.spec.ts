import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  PublicLinkSchema,
  TeamInvitationStatusSchema,
  TeamPlanSchema,
  TeamRoleSchema,
  TeamSettingsSchema,
  TeamStatusSchema,
  TeamVisibilitySchema,
} from "./shared/schemas";

export class InvalidTeamError extends Schema.TaggedError<
  InvalidTeamError,
  { readonly brand: unique symbol }
>()("InvalidTeamError", {
  reason: Schema.String,
}) {}

export class TeamNotFoundError extends Schema.TaggedError<
  TeamNotFoundError,
  { readonly brand: unique symbol }
>()("TeamNotFoundError", {
  teamId: Schema.String,
}) {}

export class TeamAccessDeniedError extends Schema.TaggedError<
  TeamAccessDeniedError,
  { readonly brand: unique symbol }
>()("TeamAccessDeniedError", {
  reason: Schema.String,
}) {}

export const TeamSummaryResult = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  slug: Schema.String,
  description: Schema.String,
  publicDescription: Schema.optional(Schema.String),
  publicLinks: Schema.optional(Schema.Array(PublicLinkSchema)),
  plan: TeamPlanSchema,
  status: TeamStatusSchema,
  visibility: Schema.optional(TeamVisibilitySchema),
  ownerAccountId: Schema.String,
  role: TeamRoleSchema,
  memberCount: Schema.Number,
  projectCount: Schema.Number,
  defaultModel: Schema.NullOr(Schema.String),
  defaultEnvironmentId: Schema.optional(Schema.NullOr(Schema.String)),
  allowGuestAccess: Schema.Boolean,
  settings: Schema.optional(TeamSettingsSchema),
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number,
});
export type TeamSummaryResult = typeof TeamSummaryResult.Type;

export const PublicTeamProjectionResult = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  slug: Schema.String,
  description: Schema.String,
  publicDescription: Schema.String,
  publicLinks: Schema.Array(PublicLinkSchema),
  visibility: Schema.Literal("public"),
  publicProjectCount: Schema.Number,
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number,
});
export type PublicTeamProjectionResult = typeof PublicTeamProjectionResult.Type;

export const TeamMemberSummaryResult = Schema.Struct({
  teamId: Schema.String,
  accountId: Schema.String,
  role: TeamRoleSchema,
  email: Schema.NullOr(Schema.String),
  displayName: Schema.NullOr(Schema.String),
  joinedAtMs: Schema.Number,
});
export type TeamMemberSummaryResult = typeof TeamMemberSummaryResult.Type;

export const TeamInvitationSummaryResult = Schema.Struct({
  id: Schema.String,
  teamId: Schema.String,
  teamName: Schema.optional(Schema.String),
  email: Schema.String,
  role: TeamRoleSchema,
  invitedByAccountId: Schema.String,
  status: TeamInvitationStatusSchema,
  createdAtMs: Schema.Number,
  expiresAtMs: Schema.Number,
  acceptedAtMs: Schema.NullOr(Schema.Number),
});
export type TeamInvitationSummaryResult = typeof TeamInvitationSummaryResult.Type;

export const TeamDetailsResult = Schema.Struct({
  team: TeamSummaryResult,
  members: Schema.Array(TeamMemberSummaryResult),
  invitations: Schema.Array(TeamInvitationSummaryResult),
  currentUserRole: TeamRoleSchema,
});
export type TeamDetailsResult = typeof TeamDetailsResult.Type;

export const TeamsListBundleResult = Schema.Struct({
  teams: Schema.Array(TeamSummaryResult),
  pendingInvitations: Schema.Array(TeamInvitationSummaryResult),
});
export type TeamsListBundleResult = typeof TeamsListBundleResult.Type;

export const InviteMemberOutcomeResult = Schema.Struct({
  kind: Schema.Literals(["added", "invited"]),
  member: Schema.NullOr(TeamMemberSummaryResult),
  invitation: Schema.NullOr(TeamInvitationSummaryResult),
});
export type InviteMemberOutcomeResult = typeof InviteMemberOutcomeResult.Type;

export const TeamErrorUnion = Schema.Union([
  InvalidTeamError,
  TeamNotFoundError,
  TeamAccessDeniedError,
]);

export default GroupSpec.make()
  // ---- Public authenticated queries & mutations ----
  .addFunction(
    FunctionSpec.publicQuery({
      name: "list",
      returns: () => TeamsListBundleResult,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "get",
      args: () => ({ teamId: Schema.String }),
      returns: () => Schema.NullOr(TeamDetailsResult),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "create",
      args: () => ({
        name: Schema.String,
        description: Schema.optional(Schema.String),
        publicDescription: Schema.optional(Schema.String),
        publicLinks: Schema.optional(Schema.Array(PublicLinkSchema)),
        plan: Schema.optional(TeamPlanSchema),
        visibility: Schema.optional(TeamVisibilitySchema),
        settings: Schema.optional(TeamSettingsSchema),
      }),
      returns: () => TeamSummaryResult,
      error: () => InvalidTeamError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "update",
      args: () => ({
        teamId: Schema.String,
        name: Schema.optional(Schema.String),
        description: Schema.optional(Schema.String),
        publicDescription: Schema.optional(Schema.String),
        publicLinks: Schema.optional(Schema.Array(PublicLinkSchema)),
        plan: Schema.optional(TeamPlanSchema),
        status: Schema.optional(TeamStatusSchema),
        visibility: Schema.optional(TeamVisibilitySchema),
        settings: Schema.optional(TeamSettingsSchema),
      }),
      returns: () => TeamSummaryResult,
      error: () => TeamErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "inviteMember",
      args: () => ({
        teamId: Schema.String,
        email: Schema.String,
        role: Schema.optional(TeamRoleSchema),
      }),
      returns: () => InviteMemberOutcomeResult,
      error: () => TeamErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "acceptInvitation",
      args: () => ({ inviteId: Schema.String }),
      returns: () => TeamSummaryResult,
      error: () => TeamErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "revokeInvitation",
      args: () => ({ inviteId: Schema.String }),
      returns: () => Schema.Boolean,
      error: () => TeamErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "updateMemberRole",
      args: () => ({
        teamId: Schema.String,
        memberAccountId: Schema.String,
        role: TeamRoleSchema,
      }),
      returns: () => TeamMemberSummaryResult,
      error: () => TeamErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "removeMember",
      args: () => ({
        teamId: Schema.String,
        memberAccountId: Schema.String,
      }),
      returns: () => Schema.Boolean,
      error: () => TeamErrorUnion,
    }).middleware(RequireAccount),
  )
  // ---- Internal server bridge for REST/SSR parity ----
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listInternal",
      args: () => ({
        accountId: Schema.String,
        email: Schema.optional(Schema.String),
      }),
      returns: () => TeamsListBundleResult,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getInternal",
      args: () => ({
        accountId: Schema.String,
        teamId: Schema.String,
      }),
      returns: () => Schema.NullOr(TeamDetailsResult),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "createInternal",
      args: () => ({
        accountId: Schema.String,
        email: Schema.optional(Schema.String),
        displayName: Schema.optional(Schema.String),
        name: Schema.String,
        description: Schema.optional(Schema.String),
        publicDescription: Schema.optional(Schema.String),
        publicLinks: Schema.optional(Schema.Array(PublicLinkSchema)),
        plan: Schema.optional(TeamPlanSchema),
        visibility: Schema.optional(TeamVisibilitySchema),
        settings: Schema.optional(TeamSettingsSchema),
      }),
      returns: () => TeamSummaryResult,
      error: () => InvalidTeamError,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "updateInternal",
      args: () => ({
        accountId: Schema.String,
        teamId: Schema.String,
        name: Schema.optional(Schema.String),
        description: Schema.optional(Schema.String),
        publicDescription: Schema.optional(Schema.String),
        publicLinks: Schema.optional(Schema.Array(PublicLinkSchema)),
        plan: Schema.optional(TeamPlanSchema),
        status: Schema.optional(TeamStatusSchema),
        visibility: Schema.optional(TeamVisibilitySchema),
        settings: Schema.optional(TeamSettingsSchema),
      }),
      returns: () => TeamSummaryResult,
      error: () => TeamErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listPublicInternal",
      returns: () => Schema.Array(PublicTeamProjectionResult),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getPublicBySlugInternal",
      args: () => ({ slug: Schema.String }),
      returns: () => Schema.NullOr(PublicTeamProjectionResult),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "inviteMemberInternal",
      args: () => ({
        accountId: Schema.String,
        teamId: Schema.String,
        email: Schema.String,
        role: Schema.optional(TeamRoleSchema),
        targetAccountId: Schema.optional(Schema.String),
        targetDisplayName: Schema.optional(Schema.String),
      }),
      returns: () => InviteMemberOutcomeResult,
      error: () => TeamErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "acceptInvitationInternal",
      args: () => ({
        accountId: Schema.String,
        email: Schema.optional(Schema.String),
        displayName: Schema.optional(Schema.String),
        inviteId: Schema.String,
      }),
      returns: () => TeamSummaryResult,
      error: () => TeamErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "revokeInvitationInternal",
      args: () => ({
        accountId: Schema.String,
        inviteId: Schema.String,
      }),
      returns: () => Schema.Boolean,
      error: () => TeamErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "updateMemberRoleInternal",
      args: () => ({
        accountId: Schema.String,
        teamId: Schema.String,
        memberAccountId: Schema.String,
        role: TeamRoleSchema,
      }),
      returns: () => TeamMemberSummaryResult,
      error: () => TeamErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "removeMemberInternal",
      args: () => ({
        accountId: Schema.String,
        teamId: Schema.String,
        memberAccountId: Schema.String,
      }),
      returns: () => Schema.Boolean,
      error: () => TeamErrorUnion,
    }),
  );
