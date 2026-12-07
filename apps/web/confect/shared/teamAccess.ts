import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { DatabaseReader } from "../_generated/services";
import type { TeamRole } from "./schemas";

/** The caller's membership row in a team, if they are a member. */
export const findTeamMembership = (accountId: string, teamId: string) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    return yield* reader
      .table("teamMembers")
      .index("by_team_account", (q) =>
        q.eq("teamId", teamId).eq("accountId", accountId),
      )
      .first()
      .pipe(Effect.orDie);
  });

/** The caller's role in a team, or null when they are not a member. */
export const findTeamRole = (accountId: string, teamId: string) =>
  findTeamMembership(accountId, teamId).pipe(
    Effect.map((m): TeamRole | null =>
      Option.isSome(m) ? m.value.role : null,
    ),
  );
