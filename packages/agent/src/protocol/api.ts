/**
 * Effect v4 `HttpApi` definition & middleware-key inversion for `PsionicApi` (`Wave 4A` / `#14808`).
 *
 * Adapted from `anomalyco/opencode` (`packages/protocol/src/api.ts`, MIT):
 * - `Authorization` bearer secret middleware (`0o600` `service.json` secret)
 * - `DirectoryMiddleware` workspace directory context (`x-psionic-directory` header / `?directory=...`)
 */
import * as Context from "effect/Context"
import { HttpApi, HttpApiMiddleware } from "effect/http-api"
import { InvalidRequestError, UnauthorizedServerError } from "./errors.ts"
import { EventGroup } from "./events.ts"
import { ServerGroup, makeSessionGroup } from "./session.ts"

export const PSIONIC_DIRECTORY_HEADER = "x-psionic-directory"

export interface WorkspaceDirectoryShape {
  readonly directory: string
}

export class WorkspaceDirectory extends Context.Service<
  WorkspaceDirectory,
  WorkspaceDirectoryShape
>()("@openagentsinc/agent/protocol/WorkspaceDirectory") {}

export class ServerAuthMiddleware extends HttpApiMiddleware.Service<ServerAuthMiddleware>()(
  "@openagentsinc/agent/protocol/ServerAuthMiddleware",
  {
    error: UnauthorizedServerError
  }
) {}

export class DirectoryMiddleware extends HttpApiMiddleware.Service<
  DirectoryMiddleware,
  { provides: WorkspaceDirectory }
>()("@openagentsinc/agent/protocol/DirectoryMiddleware", {
  error: InvalidRequestError
}) {}

/**
 * Middleware-key inversion factory allowing downstream hosts to inject a custom
 * workspace-location middleware key while keeping protocol definitions pure.
 */
export const makePsionicApi = <
  DirectoryId extends HttpApiMiddleware.AnyId,
  DirectoryService
>(options: {
  readonly directoryMiddleware: Context.Key<DirectoryId, DirectoryService>
}) =>
  HttpApi.make("psionic")
    .add(ServerGroup)
    .add(makeSessionGroup(options.directoryMiddleware))
    .add(EventGroup)
    .middleware(ServerAuthMiddleware)

export const PsionicApi = makePsionicApi({
  directoryMiddleware: DirectoryMiddleware
})

export type PsionicApi = typeof PsionicApi
