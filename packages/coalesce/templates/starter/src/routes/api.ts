import type { CoalesceRouter } from "@openagentsinc/coalesce/server"
import { chirpsHandler } from "../handlers/chirps.ts"

export function registerApiRoutes(router: CoalesceRouter): void {
  router.prefix("/api/v1", (v1) => {
    v1.group({ middleware: ["api"] }, (api) => {
      api.resource("/chirps", chirpsHandler, {
        only: ["index", "store", "show", "destroy"]
      })
    })
  })
}
