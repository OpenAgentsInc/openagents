import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import {
  canManageTeamRole,
  isEmailValid,
  normalizeEmail,
  slugifyName,
  TEAM_INVITATION_TTL_MS,
  type PublicLink,
  type TeamPlan,
  type TeamRole,
  type TeamSettings,
  type TeamStatus,
  type TeamVisibility,
} from "./shared/schemas";
import teamsSpec, {
  InvalidTeamError,
  TeamAccessDeniedError,
  TeamNotFoundError,
  type InviteMemberOutcomeResult,
  type PublicTeamProjectionResult,
  type TeamDetailsResult,
  type TeamInvitationSummaryResult,
  type TeamMemberSummaryResult,
  type TeamsListBundleResult,
  type TeamSummaryResult,
} from "./teams.spec";

const normalizePublicLinks = (
  links: ReadonlyArray<PublicLink> | undefined,
): Array<PublicLink> | undefined => {
  if (links === undefined) return undefined;
  const out: Array<PublicLink> = [];
  for (const link of links.slice(0, 12)) {
    const label = link.label.trim().slice(0, 64);
    const url = link.url.trim().slice(0, 512);
    if (label.length === 0 || !/^https?:\/\//i.test(url)) continue;
    out.push({ label, url });
  }
  return out;
};

const buildTeamSummary = (
  team: {
    readonly teamId: string;
    readonly name: string;
    readonly slug: string;
    readonly description?: string | undefined;
    readonly publicDescription?: string | undefined;
    readonly publicLinks?: ReadonlyArray<PublicLink> | undefined;
    readonly plan: TeamPlan;
    readonly status: TeamStatus;
    readonly visibility?: TeamVisibility | undefined;
    readonly ownerAccountId: string;
    readonly settings?: TeamSettings | undefined;
    readonly createdMs: number;
    readonly updatedMs: number;
  },
  role: TeamRole,
  memberCount: number,
  projectCount: number,
): TeamSummaryResult => ({
  id: team.teamId,
  name: team.name,
  slug: team.slug,
  description: team.description ?? "",
  ...(team.publicDescription !== undefined
    ? { publicDescription: team.publicDescription }
    : {}),
  ...(team.publicLinks !== undefined
    ? { publicLinks: [...team.publicLinks] }
    : {}),
  plan: team.plan,
  status: team.status,
  visibility: team.visibility ?? "private",
  ownerAccountId: team.ownerAccountId,
  role,
  memberCount,
  projectCount,
  defaultModel: team.settings?.defaultModel || null,
  defaultEnvironmentId: team.settings?.defaultEnvironmentId || null,
  allowGuestAccess: team.settings?.allowGuestAccess ?? false,
  ...(team.settings !== undefined ? { settings: team.settings } : {}),
  createdAtMs: team.createdMs,
  updatedAtMs: team.updatedMs,
});

const enrichTeamSummary = (teamId: string, role: TeamRole) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const teamOpt = yield* reader
      .table("teams")
      .index("by_teamId", (q) => q.eq("teamId", teamId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(teamOpt)) return null;

    const [members, projects] = yield* Effect.all([
      reader
        .table("teamMembers")
        .index("by_team", (q) => q.eq("teamId", teamId))
        .collect()
        .pipe(Effect.orDie),
      reader
        .table("projects")
        .index("by_team", (q) => q.eq("teamId", teamId))
        .collect()
        .pipe(Effect.orDie),
    ]);

    const activeProjects = projects.filter((p) => p.archived !== true);
    return buildTeamSummary(
      teamOpt.value,
      role,
      members.length,
      activeProjects.length,
    );
  });

const resolveActorEmail = (accountId: string, explicitEmail?: string) =>
  Effect.gen(function* () {
    if (explicitEmail && explicitEmail.trim().length > 0) {
      return normalizeEmail(explicitEmail);
    }
    const reader = yield* DatabaseReader;
    const acctOpt = yield* reader
      .table("accounts")
      .index("by_accountId", (q) => q.eq("accountId", accountId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isSome(acctOpt) && acctOpt.value.email) {
      return normalizeEmail(acctOpt.value.email);
    }
    return null;
  });

const listTeamsForAccount = (
  accountId: string,
  explicitEmail?: string,
): Effect.Effect<TeamsListBundleResult, never, DatabaseReader> =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const memberships = yield* reader
      .table("teamMembers")
      .index("by_account", (q) => q.eq("accountId", accountId))
      .collect()
      .pipe(Effect.orDie);

    const teams: Array<TeamSummaryResult> = [];
    for (const m of memberships) {
      const summary = yield* enrichTeamSummary(m.teamId, m.role);
      if (summary !== null && summary.status !== "archived") {
        teams.push(summary);
      }
    }
    teams.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.name.localeCompare(b.name));

    const email = yield* resolveActorEmail(accountId, explicitEmail);
    const pendingInvitations: Array<TeamInvitationSummaryResult> = [];
    if (email !== null) {
      const now = Date.now();
      const rawInvites = yield* reader
        .table("teamInvitations")
        .index("by_email_status", (q) =>
          q.eq("email", email).eq("status", "pending"),
        )
        .collect()
        .pipe(Effect.orDie);

      for (const inv of rawInvites) {
        if (inv.expiresMs <= now) continue;
        const teamOpt = yield* reader
          .table("teams")
          .index("by_teamId", (q) => q.eq("teamId", inv.teamId))
          .first()
          .pipe(Effect.orDie);
        pendingInvitations.push({
          id: inv.inviteId,
          teamId: inv.teamId,
          ...(Option.isSome(teamOpt) ? { teamName: teamOpt.value.name } : {}),
          email: inv.email,
          role: inv.role,
          invitedByAccountId: inv.invitedByAccountId,
          status: inv.status,
          createdAtMs: inv.createdMs,
          expiresAtMs: inv.expiresMs,
          acceptedAtMs: inv.acceptedMs ?? null,
        });
      }
    }

    return { teams, pendingInvitations };
  });

const getTeamDetailsForAccount = (
  accountId: string,
  teamId: string,
): Effect.Effect<TeamDetailsResult | null, never, DatabaseReader> =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const membershipOpt = yield* reader
      .table("teamMembers")
      .index("by_team_account", (q) =>
        q.eq("teamId", teamId).eq("accountId", accountId),
      )
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(membershipOpt)) {
      return null;
    }

    const summary = yield* enrichTeamSummary(teamId, membershipOpt.value.role);
    if (summary === null) return null;

    const [memberDocs, inviteDocs] = yield* Effect.all([
      reader
        .table("teamMembers")
        .index("by_team", (q) => q.eq("teamId", teamId))
        .collect()
        .pipe(Effect.orDie),
      reader
        .table("teamInvitations")
        .index("by_team_status", (q) =>
          q.eq("teamId", teamId).eq("status", "pending"),
        )
        .collect()
        .pipe(Effect.orDie),
    ]);

    const members: Array<TeamMemberSummaryResult> = [];
    for (const m of memberDocs) {
      let email = m.email ?? null;
      let displayName = m.displayName ?? null;
      if (email === null || displayName === null) {
        const acctOpt = yield* reader
          .table("accounts")
          .index("by_accountId", (q) => q.eq("accountId", m.accountId))
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(acctOpt)) {
          email = email ?? acctOpt.value.email ?? null;
          displayName = displayName ?? acctOpt.value.displayName ?? null;
        }
      }
      members.push({
        teamId: m.teamId,
        accountId: m.accountId,
        role: m.role,
        email,
        displayName,
        joinedAtMs: m.joinedMs,
      });
    }

    const now = Date.now();
    const invitations: Array<TeamInvitationSummaryResult> = inviteDocs
      .filter((inv) => inv.expiresMs > now)
      .map((inv) => ({
        id: inv.inviteId,
        teamId: inv.teamId,
        teamName: summary.name,
        email: inv.email,
        role: inv.role,
        invitedByAccountId: inv.invitedByAccountId,
        status: inv.status,
        createdAtMs: inv.createdMs,
        expiresAtMs: inv.expiresMs,
        acceptedAtMs: inv.acceptedMs ?? null,
      }));

    return {
      team: summary,
      members,
      invitations,
      currentUserRole: membershipOpt.value.role,
    };
  });

const createTeamForAccount = (params: {
  readonly accountId: string;
  readonly email?: string | undefined;
  readonly displayName?: string | undefined;
  readonly name: string;
  readonly description?: string | undefined;
  readonly publicDescription?: string | undefined;
  readonly publicLinks?: ReadonlyArray<PublicLink> | undefined;
  readonly plan?: TeamPlan | undefined;
  readonly visibility?: TeamVisibility | undefined;
  readonly settings?: TeamSettings | undefined;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;

    const trimmedName = params.name.trim();
    if (trimmedName.length === 0 || trimmedName.length > 80) {
      return yield* InvalidTeamError.make({
        reason: "Team name must be between 1 and 80 characters.",
      });
    }

    const now = Date.now();
    const teamId = globalThis.crypto.randomUUID();
    const baseSlug = slugifyName(trimmedName, "team");
    const slugConflict = yield* reader
      .table("teams")
      .index("by_slug", (q) => q.eq("slug", baseSlug))
      .first()
      .pipe(Effect.orDie);
    const slug = Option.isSome(slugConflict)
      ? `${baseSlug}-${teamId.slice(-6)}`
      : baseSlug;

    const description = params.description?.trim() ?? "";
    const publicDescription = params.publicDescription?.trim() ?? "";
    const publicLinks = normalizePublicLinks(params.publicLinks);
    const plan: TeamPlan = params.plan ?? "free";
    const visibility: TeamVisibility = params.visibility ?? "private";

    const id = yield* writer
      .table("teams")
      .insert({
        teamId,
        name: trimmedName,
        slug,
        ...(description.length > 0 ? { description } : {}),
        ...(publicDescription.length > 0 ? { publicDescription } : {}),
        ...(publicLinks !== undefined && publicLinks.length > 0 ? { publicLinks } : {}),
        plan,
        status: "active",
        visibility,
        ownerAccountId: params.accountId,
        ...(params.settings !== undefined ? { settings: params.settings } : {}),
        createdMs: now,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    const normalizedEmail = params.email ? normalizeEmail(params.email) : undefined;
    yield* writer
      .table("teamMembers")
      .insert({
        teamId,
        accountId: params.accountId,
        role: "owner",
        ...(normalizedEmail && normalizedEmail.length > 0
          ? { email: normalizedEmail }
          : {}),
        ...(params.displayName && params.displayName.trim().length > 0
          ? { displayName: params.displayName.trim() }
          : {}),
        joinedMs: now,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    const doc = yield* reader.table("teams").get(id).pipe(Effect.orDie);
    return buildTeamSummary(doc, "owner", 1, 0);
  });

const updateTeamForAccount = (params: {
  readonly accountId: string;
  readonly teamId: string;
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly publicDescription?: string | undefined;
  readonly publicLinks?: ReadonlyArray<PublicLink> | undefined;
  readonly plan?: TeamPlan | undefined;
  readonly status?: TeamStatus | undefined;
  readonly visibility?: TeamVisibility | undefined;
  readonly settings?: TeamSettings | undefined;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;

    const teamOpt = yield* reader
      .table("teams")
      .index("by_teamId", (q) => q.eq("teamId", params.teamId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(teamOpt)) {
      return yield* TeamNotFoundError.make({ teamId: params.teamId });
    }

    const membershipOpt = yield* reader
      .table("teamMembers")
      .index("by_team_account", (q) =>
        q.eq("teamId", params.teamId).eq("accountId", params.accountId),
      )
      .first()
      .pipe(Effect.orDie);

    if (
      Option.isNone(membershipOpt) ||
      !canManageTeamRole(membershipOpt.value.role)
    ) {
      return yield* TeamAccessDeniedError.make({
        reason: "Only team owners and admins can update team settings.",
      });
    }

    let nextName = teamOpt.value.name;
    if (params.name !== undefined) {
      const trimmed = params.name.trim();
      if (trimmed.length === 0 || trimmed.length > 80) {
        return yield* InvalidTeamError.make({
          reason: "Team name must be between 1 and 80 characters.",
        });
      }
      nextName = trimmed;
    }

    const mergedSettings: TeamSettings | undefined =
      params.settings !== undefined
        ? (() => {
            const base = teamOpt.value.settings ?? {};
            const nextDefaultModel =
              params.settings.defaultModel !== undefined
                ? params.settings.defaultModel.trim()
                : base.defaultModel;
            const nextDefaultEnvId =
              params.settings.defaultEnvironmentId !== undefined
                ? params.settings.defaultEnvironmentId.trim()
                : base.defaultEnvironmentId;
            const nextAllowGuest =
              params.settings.allowGuestAccess !== undefined
                ? params.settings.allowGuestAccess
                : base.allowGuestAccess;
            const nextBillingEmail =
              params.settings.billingEmail !== undefined
                ? params.settings.billingEmail
                : base.billingEmail;
            const nextBillingAddress =
              params.settings.billingAddress !== undefined
                ? params.settings.billingAddress
                : base.billingAddress;
            const nextMonthlyBudget =
              params.settings.monthlyBudgetUsdMicros !== undefined
                ? params.settings.monthlyBudgetUsdMicros
                : base.monthlyBudgetUsdMicros;
            const nextStripeCustomerId =
              params.settings.stripeCustomerId !== undefined
                ? params.settings.stripeCustomerId
                : base.stripeCustomerId;
            const nextZdrPreferred =
              params.settings.zdrPreferred !== undefined
                ? params.settings.zdrPreferred
                : base.zdrPreferred;
            return {
              ...(nextDefaultModel && nextDefaultModel.length > 0
                ? { defaultModel: nextDefaultModel }
                : {}),
              ...(nextDefaultEnvId && nextDefaultEnvId.length > 0
                ? { defaultEnvironmentId: nextDefaultEnvId }
                : {}),
              ...(nextAllowGuest !== undefined
                ? { allowGuestAccess: nextAllowGuest }
                : {}),
              ...(nextBillingEmail !== undefined
                ? { billingEmail: nextBillingEmail }
                : {}),
              ...(nextBillingAddress !== undefined
                ? { billingAddress: nextBillingAddress }
                : {}),
              ...(nextMonthlyBudget !== undefined
                ? { monthlyBudgetUsdMicros: nextMonthlyBudget }
                : {}),
              ...(nextStripeCustomerId && nextStripeCustomerId.length > 0
                ? { stripeCustomerId: nextStripeCustomerId }
                : {}),
              ...(nextZdrPreferred !== undefined
                ? { zdrPreferred: nextZdrPreferred }
                : {}),
            };
          })()
        : undefined;

    const publicLinks = normalizePublicLinks(params.publicLinks);
    const now = Date.now();
    yield* writer
      .table("teams")
      .patch(teamOpt.value._id, {
        name: nextName,
        ...(params.description !== undefined
          ? { description: params.description.trim() }
          : {}),
        ...(params.publicDescription !== undefined
          ? { publicDescription: params.publicDescription.trim() }
          : {}),
        ...(publicLinks !== undefined ? { publicLinks } : {}),
        ...(params.plan !== undefined ? { plan: params.plan } : {}),
        ...(params.status !== undefined ? { status: params.status } : {}),
        ...(params.visibility !== undefined
          ? { visibility: params.visibility }
          : {}),
        ...(mergedSettings !== undefined ? { settings: mergedSettings } : {}),
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    const summary = yield* enrichTeamSummary(
      params.teamId,
      membershipOpt.value.role,
    );
    if (summary === null) {
      return yield* TeamNotFoundError.make({ teamId: params.teamId });
    }
    return summary;
  });

const inviteMemberForAccount = (params: {
  readonly accountId: string;
  readonly teamId: string;
  readonly email: string;
  readonly role?: TeamRole | undefined;
  readonly targetAccountId?: string | undefined;
  readonly targetDisplayName?: string | undefined;
}): Effect.Effect<
  InviteMemberOutcomeResult,
  InvalidTeamError | TeamNotFoundError | TeamAccessDeniedError,
  DatabaseReader | DatabaseWriter
> =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;

    const teamOpt = yield* reader
      .table("teams")
      .index("by_teamId", (q) => q.eq("teamId", params.teamId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(teamOpt)) {
      return yield* TeamNotFoundError.make({ teamId: params.teamId });
    }

    const actorMembership = yield* reader
      .table("teamMembers")
      .index("by_team_account", (q) =>
        q.eq("teamId", params.teamId).eq("accountId", params.accountId),
      )
      .first()
      .pipe(Effect.orDie);

    if (
      Option.isNone(actorMembership) ||
      !canManageTeamRole(actorMembership.value.role)
    ) {
      return yield* TeamAccessDeniedError.make({
        reason: "Only team owners and admins can invite members.",
      });
    }

    if (!isEmailValid(params.email)) {
      return yield* InvalidTeamError.make({
        reason: "Enter a valid member email address.",
      });
    }
    const email = normalizeEmail(params.email);
    const targetRole: TeamRole = params.role ?? "member";

    if (targetRole === "owner" && actorMembership.value.role !== "owner") {
      return yield* TeamAccessDeniedError.make({
        reason: "Only a team owner can grant the owner role.",
      });
    }

    // Check if targetAccountId was resolved directly (e.g. WorkOS User Management lookup)
    // or if an existing OpenAgents account matches this email (v4 addUserToTeam parity).
    const explicitTargetId = params.targetAccountId?.trim() ?? "";
    const existingAcctOpt =
      explicitTargetId.length > 0
        ? Option.none()
        : yield* reader
            .table("accounts")
            .index("by_email", (q) => q.eq("email", email))
            .first()
            .pipe(Effect.orDie);

    const resolvedTargetAccountId =
      explicitTargetId.length > 0
        ? explicitTargetId
        : Option.isSome(existingAcctOpt)
          ? existingAcctOpt.value.accountId
          : "";
    const resolvedTargetDisplayName =
      params.targetDisplayName?.trim() ||
      (Option.isSome(existingAcctOpt) ? existingAcctOpt.value.displayName : undefined);

    const now = Date.now();
    if (resolvedTargetAccountId.length > 0) {
      const existingMember = yield* reader
        .table("teamMembers")
        .index("by_team_account", (q) =>
          q.eq("teamId", params.teamId).eq("accountId", resolvedTargetAccountId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existingMember)) {
        return yield* InvalidTeamError.make({
          reason: `${email} is already a member of this team.`,
        });
      }

      yield* writer
        .table("teamMembers")
        .insert({
          teamId: params.teamId,
          accountId: resolvedTargetAccountId,
          role: targetRole,
          email,
          ...(resolvedTargetDisplayName ? { displayName: resolvedTargetDisplayName } : {}),
          joinedMs: now,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      yield* writer
        .table("teams")
        .patch(teamOpt.value._id, { updatedMs: now })
        .pipe(Effect.orDie);

      return {
        kind: "added",
        member: {
          teamId: params.teamId,
          accountId: resolvedTargetAccountId,
          role: targetRole,
          email,
          displayName: resolvedTargetDisplayName ?? null,
          joinedAtMs: now,
        },
        invitation: null,
      };
    }

    // Check if a pending invitation already exists for this team + email
    const existingPending = yield* reader
      .table("teamInvitations")
      .index("by_team_status", (q) =>
        q.eq("teamId", params.teamId).eq("status", "pending"),
      )
      .collect()
      .pipe(Effect.orDie);

    const duplicate = existingPending.find(
      (inv) => inv.email === email && inv.expiresMs > now,
    );
    if (duplicate) {
      yield* writer
        .table("teamInvitations")
        .patch(duplicate._id, {
          role: targetRole,
          expiresMs: now + TEAM_INVITATION_TTL_MS,
        })
        .pipe(Effect.orDie);

      return {
        kind: "invited",
        member: null,
        invitation: {
          id: duplicate.inviteId,
          teamId: params.teamId,
          teamName: teamOpt.value.name,
          email,
          role: targetRole,
          invitedByAccountId: params.accountId,
          status: "pending",
          createdAtMs: duplicate.createdMs,
          expiresAtMs: now + TEAM_INVITATION_TTL_MS,
          acceptedAtMs: null,
        },
      };
    }

    const inviteId = globalThis.crypto.randomUUID();
    const expiresMs = now + TEAM_INVITATION_TTL_MS;
    yield* writer
      .table("teamInvitations")
      .insert({
        inviteId,
        teamId: params.teamId,
        email,
        role: targetRole,
        invitedByAccountId: params.accountId,
        status: "pending",
        createdMs: now,
        expiresMs,
      })
      .pipe(Effect.orDie);

    return {
      kind: "invited",
      member: null,
      invitation: {
        id: inviteId,
        teamId: params.teamId,
        teamName: teamOpt.value.name,
        email,
        role: targetRole,
        invitedByAccountId: params.accountId,
        status: "pending",
        createdAtMs: now,
        expiresAtMs: expiresMs,
        acceptedAtMs: null,
      },
    };
  });

const acceptInvitationForAccount = (params: {
  readonly accountId: string;
  readonly email?: string | undefined;
  readonly displayName?: string | undefined;
  readonly inviteId: string;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;

    const invOpt = yield* reader
      .table("teamInvitations")
      .index("by_inviteId", (q) => q.eq("inviteId", params.inviteId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(invOpt)) {
      return yield* TeamNotFoundError.make({ teamId: params.inviteId });
    }
    const inv = invOpt.value;
    const now = Date.now();
    if (inv.status !== "pending" || inv.expiresMs <= now) {
      return yield* InvalidTeamError.make({
        reason: "This team invitation is expired or no longer pending.",
      });
    }

    const actorEmail = yield* resolveActorEmail(params.accountId, params.email);
    if (actorEmail !== null && actorEmail !== inv.email) {
      return yield* TeamAccessDeniedError.make({
        reason: "This invitation is addressed to a different email address.",
      });
    }

    const existingMember = yield* reader
      .table("teamMembers")
      .index("by_team_account", (q) =>
        q.eq("teamId", inv.teamId).eq("accountId", params.accountId),
      )
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(existingMember)) {
      yield* writer
        .table("teamMembers")
        .insert({
          teamId: inv.teamId,
          accountId: params.accountId,
          role: inv.role,
          email: inv.email,
          ...(params.displayName && params.displayName.trim().length > 0
            ? { displayName: params.displayName.trim() }
            : {}),
          joinedMs: now,
          updatedMs: now,
        })
        .pipe(Effect.orDie);
    }

    yield* writer
      .table("teamInvitations")
      .patch(inv._id, { status: "accepted", acceptedMs: now })
      .pipe(Effect.orDie);

    const summary = yield* enrichTeamSummary(
      inv.teamId,
      Option.isSome(existingMember) ? existingMember.value.role : inv.role,
    );
    if (summary === null) {
      return yield* TeamNotFoundError.make({ teamId: inv.teamId });
    }
    return summary;
  });

const revokeInvitationForAccount = (accountId: string, inviteId: string) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;

    const invOpt = yield* reader
      .table("teamInvitations")
      .index("by_inviteId", (q) => q.eq("inviteId", inviteId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(invOpt)) {
      return yield* TeamNotFoundError.make({ teamId: inviteId });
    }

    const membershipOpt = yield* reader
      .table("teamMembers")
      .index("by_team_account", (q) =>
        q.eq("teamId", invOpt.value.teamId).eq("accountId", accountId),
      )
      .first()
      .pipe(Effect.orDie);

    if (
      Option.isNone(membershipOpt) ||
      !canManageTeamRole(membershipOpt.value.role)
    ) {
      return yield* TeamAccessDeniedError.make({
        reason: "Only team owners and admins can revoke invitations.",
      });
    }

    yield* writer
      .table("teamInvitations")
      .patch(invOpt.value._id, { status: "revoked" })
      .pipe(Effect.orDie);

    return true;
  });

const updateMemberRoleForAccount = (params: {
  readonly accountId: string;
  readonly teamId: string;
  readonly memberAccountId: string;
  readonly role: TeamRole;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;

    const actorOpt = yield* reader
      .table("teamMembers")
      .index("by_team_account", (q) =>
        q.eq("teamId", params.teamId).eq("accountId", params.accountId),
      )
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(actorOpt) || !canManageTeamRole(actorOpt.value.role)) {
      return yield* TeamAccessDeniedError.make({
        reason: "Only team owners and admins can change member roles.",
      });
    }

    const targetOpt = yield* reader
      .table("teamMembers")
      .index("by_team_account", (q) =>
        q.eq("teamId", params.teamId).eq("accountId", params.memberAccountId),
      )
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(targetOpt)) {
      return yield* TeamNotFoundError.make({ teamId: params.memberAccountId });
    }

    if (
      (targetOpt.value.role === "owner" || params.role === "owner") &&
      actorOpt.value.role !== "owner"
    ) {
      return yield* TeamAccessDeniedError.make({
        reason: "Only a team owner can promote or demote an owner.",
      });
    }

    if (targetOpt.value.role === "owner" && params.role !== "owner") {
      const members = yield* reader
        .table("teamMembers")
        .index("by_team", (q) => q.eq("teamId", params.teamId))
        .collect()
        .pipe(Effect.orDie);
      const owners = members.filter((m) => m.role === "owner");
      if (owners.length <= 1) {
        return yield* InvalidTeamError.make({
          reason: "Cannot demote the last owner of a team.",
        });
      }
    }

    const now = Date.now();
    yield* writer
      .table("teamMembers")
      .patch(targetOpt.value._id, { role: params.role, updatedMs: now })
      .pipe(Effect.orDie);

    return {
      teamId: targetOpt.value.teamId,
      accountId: targetOpt.value.accountId,
      role: params.role,
      email: targetOpt.value.email ?? null,
      displayName: targetOpt.value.displayName ?? null,
      joinedAtMs: targetOpt.value.joinedMs,
    };
  });

const removeMemberForAccount = (params: {
  readonly accountId: string;
  readonly teamId: string;
  readonly memberAccountId: string;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;

    const actorOpt = yield* reader
      .table("teamMembers")
      .index("by_team_account", (q) =>
        q.eq("teamId", params.teamId).eq("accountId", params.accountId),
      )
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(actorOpt)) {
      return yield* TeamAccessDeniedError.make({
        reason: "Not a member of this team.",
      });
    }

    const isSelf = params.accountId === params.memberAccountId;
    if (!isSelf && !canManageTeamRole(actorOpt.value.role)) {
      return yield* TeamAccessDeniedError.make({
        reason: "Only team owners and admins can remove other members.",
      });
    }

    const targetOpt = yield* reader
      .table("teamMembers")
      .index("by_team_account", (q) =>
        q.eq("teamId", params.teamId).eq("accountId", params.memberAccountId),
      )
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(targetOpt)) {
      return yield* TeamNotFoundError.make({ teamId: params.memberAccountId });
    }

    if (
      targetOpt.value.role === "owner" &&
      !isSelf &&
      actorOpt.value.role !== "owner"
    ) {
      return yield* TeamAccessDeniedError.make({
        reason: "Only an owner can remove another owner.",
      });
    }

    if (targetOpt.value.role === "owner") {
      const members = yield* reader
        .table("teamMembers")
        .index("by_team", (q) => q.eq("teamId", params.teamId))
        .collect()
        .pipe(Effect.orDie);
      const owners = members.filter((m) => m.role === "owner");
      if (owners.length <= 1) {
        return yield* InvalidTeamError.make({
          reason: "Cannot remove the last owner of a team.",
        });
      }
    }

    yield* writer.table("teamMembers").delete(targetOpt.value._id);
    return true;
  });

// ---- Public implementations ----

const list = FunctionImpl.make(schema, teamsSpec, "list", () =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    return yield* listTeamsForAccount(account.accountId, account.email);
  }),
);

const get = FunctionImpl.make(schema, teamsSpec, "get", ({ teamId }) =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    return yield* getTeamDetailsForAccount(account.accountId, teamId);
  }),
);

const create = FunctionImpl.make(
  schema,
  teamsSpec,
  "create",
  ({ description, name, plan, publicDescription, publicLinks, settings, visibility }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* createTeamForAccount({
        accountId: account.accountId,
        email: account.email,
        name,
        description,
        publicDescription,
        publicLinks,
        plan,
        visibility,
        settings,
      });
    }),
);

const update = FunctionImpl.make(
  schema,
  teamsSpec,
  "update",
  ({ description, name, plan, publicDescription, publicLinks, settings, status, teamId, visibility }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* updateTeamForAccount({
        accountId: account.accountId,
        teamId,
        name,
        description,
        publicDescription,
        publicLinks,
        plan,
        status,
        visibility,
        settings,
      });
    }),
);

const inviteMember = FunctionImpl.make(
  schema,
  teamsSpec,
  "inviteMember",
  ({ email, role, teamId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* inviteMemberForAccount({
        accountId: account.accountId,
        teamId,
        email,
        role,
      });
    }),
);

const acceptInvitation = FunctionImpl.make(
  schema,
  teamsSpec,
  "acceptInvitation",
  ({ inviteId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* acceptInvitationForAccount({
        accountId: account.accountId,
        email: account.email,
        inviteId,
      });
    }),
);

const revokeInvitation = FunctionImpl.make(
  schema,
  teamsSpec,
  "revokeInvitation",
  ({ inviteId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* revokeInvitationForAccount(account.accountId, inviteId);
    }),
);

const updateMemberRole = FunctionImpl.make(
  schema,
  teamsSpec,
  "updateMemberRole",
  ({ memberAccountId, role, teamId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* updateMemberRoleForAccount({
        accountId: account.accountId,
        teamId,
        memberAccountId,
        role,
      });
    }),
);

const removeMember = FunctionImpl.make(
  schema,
  teamsSpec,
  "removeMember",
  ({ memberAccountId, teamId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* removeMemberForAccount({
        accountId: account.accountId,
        teamId,
        memberAccountId,
      });
    }),
);

// ---- Internal server bridge implementations ----

const listInternal = FunctionImpl.make(
  schema,
  teamsSpec,
  "listInternal",
  ({ accountId, email }) => listTeamsForAccount(accountId, email),
);

const getInternal = FunctionImpl.make(
  schema,
  teamsSpec,
  "getInternal",
  ({ accountId, teamId }) => getTeamDetailsForAccount(accountId, teamId),
);

const createInternal = FunctionImpl.make(
  schema,
  teamsSpec,
  "createInternal",
  ({ accountId, description, displayName, email, name, plan, publicDescription, publicLinks, settings, visibility }) =>
    createTeamForAccount({
      accountId,
      email,
      displayName,
      name,
      description,
      publicDescription,
      publicLinks,
      plan,
      visibility,
      settings,
    }),
);

const updateInternal = FunctionImpl.make(
  schema,
  teamsSpec,
  "updateInternal",
  ({ accountId, description, name, plan, publicDescription, publicLinks, settings, status, teamId, visibility }) =>
    updateTeamForAccount({
      accountId,
      teamId,
      name,
      description,
      publicDescription,
      publicLinks,
      plan,
      status,
      visibility,
      settings,
    }),
);

const projectPublicTeam = (
  team: {
    readonly teamId: string;
    readonly name: string;
    readonly slug: string;
    readonly description?: string | undefined;
    readonly publicDescription?: string | undefined;
    readonly publicLinks?: ReadonlyArray<PublicLink> | undefined;
    readonly createdMs: number;
    readonly updatedMs: number;
  },
  publicProjectCount: number,
): PublicTeamProjectionResult => ({
  id: team.teamId,
  name: team.name,
  slug: team.slug,
  description: team.description ?? "",
  publicDescription: team.publicDescription ?? team.description ?? "",
  publicLinks: team.publicLinks ? [...team.publicLinks] : [],
  visibility: "public",
  publicProjectCount,
  createdAtMs: team.createdMs,
  updatedAtMs: team.updatedMs,
});

const listPublicInternal = FunctionImpl.make(
  schema,
  teamsSpec,
  "listPublicInternal",
  () =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const publicTeams = yield* reader
        .table("teams")
        .index("by_visibility_slug", (q) => q.eq("visibility", "public"))
        .collect()
        .pipe(Effect.orDie);
      const out: Array<PublicTeamProjectionResult> = [];
      for (const team of publicTeams) {
        if (team.status !== "active") continue;
        const projects = yield* reader
          .table("projects")
          .index("by_team", (q) => q.eq("teamId", team.teamId))
          .collect()
          .pipe(Effect.orDie);
        const publicCount = projects.filter(
          (p) => p.visibility === "public" && p.archived !== true,
        ).length;
        out.push(projectPublicTeam(team, publicCount));
      }
      out.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.name.localeCompare(b.name));
      return out;
    }),
);

const getPublicBySlugInternal = FunctionImpl.make(
  schema,
  teamsSpec,
  "getPublicBySlugInternal",
  ({ slug }) =>
    Effect.gen(function* () {
      const cleanSlug = slug.trim().toLowerCase();
      if (cleanSlug.length === 0) return null;
      const reader = yield* DatabaseReader;
      const teamOpt = yield* reader
        .table("teams")
        .index("by_visibility_slug", (q) =>
          q.eq("visibility", "public").eq("slug", cleanSlug),
        )
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(teamOpt) || teamOpt.value.status !== "active") {
        return null;
      }
      const projects = yield* reader
        .table("projects")
        .index("by_team", (q) => q.eq("teamId", teamOpt.value.teamId))
        .collect()
        .pipe(Effect.orDie);
      const publicCount = projects.filter(
        (p) => p.visibility === "public" && p.archived !== true,
      ).length;
      return projectPublicTeam(teamOpt.value, publicCount);
    }),
);

const inviteMemberInternal = FunctionImpl.make(
  schema,
  teamsSpec,
  "inviteMemberInternal",
  ({ accountId, email, role, targetAccountId, targetDisplayName, teamId }) =>
    inviteMemberForAccount({
      accountId,
      teamId,
      email,
      role,
      targetAccountId,
      targetDisplayName,
    }),
);

const acceptInvitationInternal = FunctionImpl.make(
  schema,
  teamsSpec,
  "acceptInvitationInternal",
  ({ accountId, displayName, email, inviteId }) =>
    acceptInvitationForAccount({ accountId, email, displayName, inviteId }),
);

const revokeInvitationInternal = FunctionImpl.make(
  schema,
  teamsSpec,
  "revokeInvitationInternal",
  ({ accountId, inviteId }) => revokeInvitationForAccount(accountId, inviteId),
);

const updateMemberRoleInternal = FunctionImpl.make(
  schema,
  teamsSpec,
  "updateMemberRoleInternal",
  ({ accountId, memberAccountId, role, teamId }) =>
    updateMemberRoleForAccount({ accountId, teamId, memberAccountId, role }),
);

const removeMemberInternal = FunctionImpl.make(
  schema,
  teamsSpec,
  "removeMemberInternal",
  ({ accountId, memberAccountId, teamId }) =>
    removeMemberForAccount({ accountId, teamId, memberAccountId }),
);

export default GroupImpl.make(schema, teamsSpec)
  .pipe(
    Layer.provide(list),
    Layer.provide(get),
    Layer.provide(create),
    Layer.provide(update),
    Layer.provide(inviteMember),
    Layer.provide(acceptInvitation),
    Layer.provide(revokeInvitation),
    Layer.provide(updateMemberRole),
    Layer.provide(removeMember),
  )
  .pipe(
    Layer.provide(listInternal),
    Layer.provide(getInternal),
    Layer.provide(createInternal),
    Layer.provide(updateInternal),
    Layer.provide(listPublicInternal),
    Layer.provide(getPublicBySlugInternal),
    Layer.provide(inviteMemberInternal),
    Layer.provide(acceptInvitationInternal),
    Layer.provide(revokeInvitationInternal),
    Layer.provide(updateMemberRoleInternal),
    Layer.provide(removeMemberInternal),
    Layer.provide(RequireAccount),
    GroupImpl.finalize,
  );
