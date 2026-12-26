import { type EffuseRouter, precognitive } from "@openagentsinc/effuse/server"
import { chirpsHandler } from "../handlers/chirps.ts"
import { CreateChirpInput } from "../models/Chirp.ts"

export function registerWebRoutes(router: EffuseRouter): void {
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
