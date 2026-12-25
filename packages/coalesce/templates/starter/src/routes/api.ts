import { type CoalesceRouter, Guard, precognitive } from "@openagentsinc/coalesce/server"
import { CreateChirpInput } from "../actions/CreateChirp.ts"
import { chirpsHandler } from "../handlers/chirps.ts"

export function registerApiRoutes(router: CoalesceRouter): void {
  router.prefix("/api/v1", (v1) => {
    v1.group({ middleware: ["api", Guard.orSession("pat")] }, (api) => {
      api.resource("/chirps", chirpsHandler, {
        only: ["index", "store", "show", "destroy"],
        middleware: {
          store: [precognitive(CreateChirpInput)]
        }
      })
    })
  })
}
