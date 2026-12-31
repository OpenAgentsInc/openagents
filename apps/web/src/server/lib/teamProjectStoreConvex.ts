/**
 * Effuse SQL `Db` Adapter for `TeamProjectStore` (`lib/teamProjectStoreConvex.ts`).
 *
 * Retained at its historical module path while delegating 100% of `teams`, `team_members`,
 * `team_invitations`, and `public_projects` operations to `makeD1TeamsRepository`.
 */
import type { DbApi, LiveQueryInvalidatorApi } from "@openagentsinc/server-core/server"
import { makeD1TeamsRepository } from "../domains/d1-accounts-billing/index.ts"
import type { TeamProjectStoreApi } from "./teamProjectStoreTypes.ts"

export const makeEffuseTeamProjectStore = (options: {
  readonly db: DbApi
  readonly mode?: TeamProjectStoreApi["mode"] | undefined
  readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
}): TeamProjectStoreApi => makeD1TeamsRepository(options)
