// Team docs in the desktop and phone shells (docs/team-docs/README.md).
//
// The shells reach the cloud through the native host's `cloudApi` call, so
// docs use the REST routes: the list and an open doc's steps are polled every
// two seconds, and edits go to the REST steps route.
import { teamDocsLayersFromApi } from "../queries/TeamDocsQueries.ts"
import {
  createRemoteTeamDocsApi,
  teamDocsApiByTeam,
  type TeamDocsRest
} from "../services/TeamDocsRemoteApi.ts"
import { invokeNativeRpc } from "./bridge.ts"
import { callAppCloudApi } from "./teamsProjectsState.ts"

const appTeamDocsRest: TeamDocsRest = async (method, path, body) => {
  const reply = await callAppCloudApi(invokeNativeRpc, method, path, body)
  // Status 0: the host did not answer, so the server was not reached.
  if (reply.status === 0) throw new Error(reply.error ?? "Offline")
  return { status: reply.status, data: reply.data ?? (reply.error !== null ? { error: reply.error } : null) }
}

export const AppTeamDocsLayers = teamDocsLayersFromApi(
  teamDocsApiByTeam((teamId) => createRemoteTeamDocsApi({ teamId, rest: appTeamDocsRest }))
)
