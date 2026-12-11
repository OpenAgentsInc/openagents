import { describe, expect } from "vitest"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  computeTeamSwitchReset,
  resolveDesiredTeamId
} from "../client/slices/AppTypes.ts"

describe("computeTeamSwitchReset Tear PBT invariants", () => {
  propTest(
    "always yields desiredTeamId === nextTeamId even when model.activeTeamId was stale against an existing personal/other-team chat",
    property(
      gen.record({
        modelActiveTeamId: gen.constantFrom(null, "team_arena", "team_beta"),
        snapshotTeamId: gen.constantFrom(null, "team_arena", "team_beta"),
        nextTeamId: gen.constantFrom(null, "team_arena", "team_beta"),
        onDocsRoute: gen.bool()
      }),
      (s) => {
        const route = s.onDocsRoute
          ? AppRoute.TeamDocs({ params: { teamId: s.snapshotTeamId ?? "team_arena" } })
          : AppRoute.Conversation({ params: { id: "sess_existing" } })
        const model = {
          route,
          activeTeamId: s.modelActiveTeamId,
          sessionId: "sess_existing",
          unsavedDraftSessionId: null as string | null
        }
        const snap = {
          sessionId: "sess_existing",
          messages: [{ id: "m1" }],
          teamId: s.snapshotTeamId
        }
        const displayedBefore = resolveDesiredTeamId(model, snap)
        const { patch, nextRoute } = computeTeamSwitchReset(model, s.nextTeamId, displayedBefore)
        const nextModel = {
          ...model,
          ...patch,
          activeTeamId: s.nextTeamId,
          route: nextRoute ?? model.route
        }
        const displayedAfter = resolveDesiredTeamId(nextModel, snap)
        expect(displayedAfter).toBe(s.nextTeamId)
      }
    ).example([
      // Jordan's exact bug: personal chat (snapshotTeamId=null) with stale model.activeTeamId="team_arena", clicking "Arena Hall"
      {
        modelActiveTeamId: "team_arena",
        snapshotTeamId: null,
        nextTeamId: "team_arena",
        onDocsRoute: false
      }
    ])
  )
})
