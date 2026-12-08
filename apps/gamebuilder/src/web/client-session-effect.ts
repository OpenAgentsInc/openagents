/**
 * Scoped Effect v4 `Context.Service` + `Layer.effect` binding for
 * `GameBuilderClientSession` (#14509).
 */
import { Context, Effect, Layer } from "effect"
import { GameBuilderClientSession } from "./client-session.ts"

export class GameBuilderClientSessionService extends Context.Service<
  GameBuilderClientSessionService,
  GameBuilderClientSession
>()("@openagentsinc/gamebuilder/GameBuilderClientSessionService") {}

export const makeGameBuilderClientSessionLayer = (
  session?: GameBuilderClientSession
): Layer.Layer<GameBuilderClientSessionService> =>
  Layer.effect(
    GameBuilderClientSessionService,
    Effect.acquireRelease(
      Effect.sync(() => session ?? new GameBuilderClientSession()),
      (client) =>
        Effect.sync(() => {
          client.dispose()
        })
    )
  )
