import { type CoalesceRouter, precognitive } from "@openagentsinc/coalesce/server"
import { CreateChirpInput } from "../actions/CreateChirp.ts"
import { chirpsHandler } from "../handlers/chirps.ts"

export function registerWebRoutes(router: CoalesceRouter): void {
  router.group({ middleware: ["web"] }, (web) => {
    web.get("/", chirpsHandler.index)
    web.resource("/chirps", chirpsHandler, {
      only: ["index", "store", "show", "destroy"],
      middleware: {
        store: [precognitive(CreateChirpInput)]
      }
    })
  })
}
