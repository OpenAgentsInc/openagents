import { type EffuseRouter, Guard, precognitive } from "@openagentsinc/effuse/server"
import { chirpsHandler } from "../handlers/chirps.ts"
import { CreateChirpInput } from "../models/Chirp.ts"

export function registerApiRoutes(router: EffuseRouter): void {
  router.prefix("/api/v1", (v1) => {
    v1.group({ middleware: ["api", Guard.optional("pat")] }, (api) => {
      api.resource("/chirps", chirpsHandler, {
        only: ["index", "store", "show", "destroy"],
        middleware: {
          store: [precognitive(CreateChirpInput)]
        }
      })
    })
  })
}
