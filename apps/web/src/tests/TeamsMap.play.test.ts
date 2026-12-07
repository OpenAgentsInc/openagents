// @vitest-environment happy-dom
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import {
  CommandAck,
  InviteTeamMemberAck,
  InviteTeamMemberCommand,
  RemoveTeamMemberCommand,
  RevokeTeamInvitationCommand,
  SessionCommandsNoop,
  UpdateTeamMemberRoleCommand
} from "../client/commands/SessionCommands.ts"
import { TeamsPage } from "../client/pages/TeamsPage.ts"
import { TeamDetailsQuery } from "../client/queries/WorkspaceQueries.ts"
import type { TeamSummary } from "@openagentsinc/shared/teams-projects.ts"

const team: TeamSummary = {
  id: "team_alpha",
  name: "Alpha Labs",
  slug: "alpha-labs",
  description: "Builds the platform",
  plan: "pro",
  status: "active",
  ownerAccountId: "acct_alice",
  role: "owner",
  memberCount: 2,
  projectCount: 3,
  defaultModel: null,
  allowGuestAccess: false,
  createdAtMs: 1000,
  updatedAtMs: 2000
}

const stateButton = Locator.inside(
  Locator.testId("team-map-inspector"),
  Locator.className("oa-inspector-card-action")
)

describe("Teams map (HtmlPlay)", () => {
  it.effect("draws Personal, teams and people, and keeps invite, role, remove and revoke working", () =>
    Effect.gen(function*() {
      const invited: Array<{ teamId: string; email: string; role: string }> = []
      const roles: Array<{ memberAccountId: string; role: string }> = []
      const removed: Array<string> = []
      const revoked: Array<string> = []
      const layer = Layer.mergeAll(
        TestHost.layer(),
        SessionCommandsNoop,
        InviteTeamMemberCommand.toLayer((args) => {
          invited.push(args)
          return Effect.succeed(
            InviteTeamMemberAck.Done({ kind: "invited", email: args.email, emailDelivered: true })
          )
        }),
        UpdateTeamMemberRoleCommand.toLayer(({ memberAccountId, role }) => {
          roles.push({ memberAccountId, role })
          return Effect.succeed(CommandAck.Ok())
        }),
        RemoveTeamMemberCommand.toLayer(({ memberAccountId }) => {
          removed.push(memberAccountId)
          return Effect.succeed(CommandAck.Ok())
        }),
        RevokeTeamInvitationCommand.toLayer(({ inviteId }) => {
          revoked.push(inviteId)
          return Effect.succeed(CommandAck.Ok())
        }),
        TeamDetailsQuery.toLayer(({ teamId }) =>
          Effect.succeed(
            teamId === "team_alpha"
              ? {
                team,
                members: [
                  {
                    teamId: "team_alpha",
                    accountId: "acct_alice",
                    role: "owner" as const,
                    email: "alice@openagents.com",
                    displayName: "Alice",
                    joinedAtMs: 1000
                  },
                  {
                    teamId: "team_alpha",
                    accountId: "acct_bob",
                    role: "member" as const,
                    email: "bob@openagents.com",
                    displayName: "Bob",
                    joinedAtMs: 1100
                  }
                ],
                invitations: [
                  {
                    id: "inv_out",
                    teamId: "team_alpha",
                    email: "carol@openagents.com",
                    role: "viewer" as const,
                    invitedByAccountId: "acct_alice",
                    status: "pending" as const,
                    createdAtMs: 1200,
                    expiresAtMs: 9000,
                    acceptedAtMs: null
                  }
                ],
                currentUserRole: "owner" as const
              }
              : null
          )
        )
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(TeamsPage, {
          activeTeamId: null,
          teams: [team],
          pendingInvitations: [
            {
              id: "inv_in",
              teamId: "team_beta",
              teamName: "Beta Works",
              email: "alice@openagents.com",
              role: "member",
              invitedByAccountId: "acct_zed",
              status: "pending",
              createdAtMs: 1300,
              expiresAtMs: 9000,
              acceptedAtMs: null
            }
          ]
        })
        yield* TestClock.adjust("50 millis")

        // Personal is the centre and in use. The team, its people and the invitations are nodes.
        yield* play.expect(Locator.testId("team-map-node-personal")).toHaveAttribute(
          "aria-label",
          "Personal, In use"
        )
        yield* play.expect(Locator.testId("team-map-node-team:team_alpha")).toHaveAttribute(
          "aria-label",
          "Alpha Labs, Owner"
        )
        yield* play.expect(Locator.testId("team-map-node-member:acct_bob")).toHaveAttribute(
          "aria-label",
          "Bob, Member"
        )
        yield* play.expect(Locator.testId("team-map-node-sent:inv_out")).toHaveAttribute(
          "data-ring",
          "warn"
        )
        yield* play.expect(Locator.testId("team-map-node-invited:inv_in")).toHaveAttribute(
          "aria-label",
          "Beta Works, Invited"
        )

        // The inspector opens on selection only: members, role and projects, one Use button.
        yield* play.expect(Locator.testId("team-map-inspector")).toBeAbsent()
        yield* play.click(Locator.testId("team-map-node-team:team_alpha"))
        yield* TestClock.adjust("20 millis")
        const card = Locator.testId("team-map-inspector-card")
        yield* play.expect(Locator.inside(card, Locator.text("2 members"))).toExist()
        yield* play.expect(Locator.inside(card, Locator.text("Owner"))).toExist()
        yield* play.expect(stateButton).toHaveText("Use")

        // Invite from the team's menu: a sheet with an email and a role.
        yield* play.click(Locator.testId("team-map-inspector-more"))
        yield* TestClock.adjust("20 millis")
        yield* play.click(Locator.testId("team-invite-team_alpha"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("team-invite-form")).toExist()
        yield* play.type(Locator.testId("team-invite-email-input"), "dave@openagents.com")
        yield* play.click(Locator.testId("team-invite-submit-btn"))
        yield* TestClock.adjust("30 millis")
        expect(invited).toEqual([
          { teamId: "team_alpha", email: "dave@openagents.com", role: "member" }
        ])
        yield* play.expect(Locator.text("Invited dave@openagents.com.")).toExist()

        // A member's role and removal are behind its menu.
        yield* play.click(Locator.testId("team-map-node-member:acct_bob"))
        yield* TestClock.adjust("20 millis")
        yield* play.click(Locator.testId("team-map-inspector-more"))
        yield* TestClock.adjust("20 millis")
        yield* play.click(Locator.testId("team-member-role-admin-acct_bob"))
        yield* TestClock.adjust("30 millis")
        expect(roles).toEqual([{ memberAccountId: "acct_bob", role: "admin" }])
        yield* play.click(Locator.testId("team-map-inspector-more"))
        yield* TestClock.adjust("20 millis")
        yield* play.click(Locator.testId("team-member-remove-acct_bob"))
        yield* TestClock.adjust("30 millis")
        expect(removed).toEqual(["acct_bob"])

        // An unanswered invitation has one button: Revoke.
        yield* play.click(Locator.testId("team-map-node-sent:inv_out"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(stateButton).toHaveText("Revoke")
        yield* play.click(stateButton)
        yield* TestClock.adjust("30 millis")
        expect(revoked).toEqual(["inv_out"])

        // Escape clears the selection.
        yield* play.click(Locator.testId("team-map-node-personal"))
        yield* TestClock.adjust("20 millis")
        yield* play.keydown(Locator.testId("team-map-canvas"), "Escape")
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("team-map-inspector")).toBeAbsent()
      }).pipe(Effect.provide(layer))
    })
  )
})
